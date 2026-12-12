import './test-isolation-guard';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { prisma } from '../db';
import { DISPOSABLE_DB_CONFIRMATION, validateDisposableTestDatabase } from '../databaseSafety';
import { persistFaceApiEnrollmentInTransaction } from '../services/biometricEnrollmentPersistence.service';
import { loadFaceApiRosterTemplates } from '../services/biometricFaceApiRosterTemplates.service';
import {
  BIOMETRIC_DESCRIPTOR_FORMAT,
  SFACE_DESCRIPTOR_FORMAT,
  buildBiometricPayload,
  encryptBiometricPayload,
  loadBiometricKeyring,
} from '../services/biometricCrypto.service';
import { BIOMETRIC_1_TO_N_POLICY_HASH, BIOMETRIC_1_TO_N_POLICY_PUBLISHED, BIOMETRIC_1_TO_N_POLICY_VERSION } from '../services/biometricConsentPolicy.service';
import { FACE_API_MODEL_NAME, FACE_API_MODEL_VERSION, FACE_API_PROVIDER_ID, matchFaceApiDescriptor } from '../services/legacyFaceApiMetadata.service';
import { evaluateRosterIdentificationConsensus } from '../services/biometricRosterIdentification.service';
import { lockBiometricSubjectLifecycle } from '../services/biometricLifecycleLock.service';
import { recordVerifiedBiometricAttendance } from '../controllers/attendance.controller';
import { withdrawBiometricConsentAndEnrollment } from '../controllers/biometricConsent.controller';
import { identifyAndMarkAttendance } from '../controllers/biometricRosterIdentification.controller';

const isDisposableTestDb = (url: string): boolean => {
  validateDisposableTestDatabase(url);
  const parsed = new URL(url);
  return parsed.hostname === '127.0.0.1' && parsed.pathname.slice(1).startsWith('ncc_biometric_test_');
};

const assertDatabaseSafety = (): string => {
  const disposableUrl = process.env.DISPOSABLE_TEST_DATABASE_URL || '';
  if (process.env.ALLOW_DISPOSABLE_TEST_DB !== 'true'
    || process.env.NCC_DISPOSABLE_DB_CONFIRMATION !== DISPOSABLE_DB_CONFIRMATION
    || !isDisposableTestDb(disposableUrl)
    || process.env.DATABASE_URL !== disposableUrl
    || process.env.DIRECT_URL !== disposableUrl) {
    throw new Error('Integration suite requires matching, explicitly confirmed loopback disposable database URLs.');
  }
  return disposableUrl;
};

const response = () => ({
  statusCode: 200,
  body: undefined as any,
  status(code: number) { this.statusCode = code; return this; },
  json(body: unknown) { this.body = body; return this; },
});

type SyntheticUser = { id: string; role: 'CADET' | 'SENIOR'; fullName: string };
type Consent = { id: string; subjectCadetId: string; consentedAt: Date; policyVersion: string; policyTextHash: string; revokedAt: Date | null };

function makePayload(cadetId: string, consent: Consent, descriptorFormat = BIOMETRIC_DESCRIPTOR_FORMAT): string {
  const descriptor = Array.from({ length: 128 }, (_, index) => index === 0 ? 1 : 0);
  const payload = buildBiometricPayload(descriptor, cadetId, { id: cadetId, role: 'CADET' }, {
    modelName: FACE_API_MODEL_NAME,
    modelVersion: FACE_API_MODEL_VERSION,
    consentPolicyVersion: consent.policyVersion,
  }, descriptorFormat, 'ATTENDANCE_1_TO_N');
  payload.captureStatus = 'SERVER_VERIFIED';
  payload.consent = {
    purpose: 'ATTENDANCE_1_TO_N',
    policyVersion: consent.policyVersion,
    consentedAt: consent.consentedAt.toISOString(),
    subjectId: cadetId,
    recordedById: cadetId,
    recordedByRole: 'CADET',
  };
  const key = Buffer.alloc(32, 47);
  return encryptBiometricPayload(payload, cadetId, { activeKeyId: 'integration-fixture', keys: { 'integration-fixture': key } });
}

function attendanceRequest(sessionId: string, operator: SyntheticUser): any {
  return {
    params: { sessionId },
    body: {},
    user: { id: operator.id, role: operator.role, fullName: operator.fullName },
  };
}

function bindingFor(cadetId: string, enrollmentId: string, consentGrantId: string, encryptedTemplate: string) {
  return {
    cadetId,
    enrollmentId,
    consentGrantId,
    encryptedTemplateSha256: createHash('sha256').update(encryptedTemplate, 'utf8').digest('hex'),
    purpose: 'ATTENDANCE_1_TO_N' as const,
  };
}

async function waitForPostgresLock(client: PrismaClient, timeoutMs = 3000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rows = await client.$queryRaw<Array<{ waiting: number }>>(Prisma.sql`
      SELECT count(*)::int AS waiting
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND state = 'active'
        AND wait_event_type = 'Lock'
        AND pid <> pg_backend_pid()
    `);
    if (rows[0]?.waiting > 0) return true;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  return false;
}

async function waitForNotificationRows(sessionId: string, expectedCount: number, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const count = await prisma.attendanceNotification.count({ where: { sessionId } });
    if (count >= expectedCount) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`Expected ${expectedCount} synthetic notification rows for a test session.`);
}

async function run(): Promise<void> {
  const disposableUrl = assertDatabaseSafety();
  assert.equal(BIOMETRIC_1_TO_N_POLICY_PUBLISHED, false, 'the 1:N policy gate must remain closed during persistence testing');
  assert.notEqual(process.env.BIOMETRICS_ENABLED, 'true');
  assert.notEqual(process.env.FACE_API_MODEL_ARTIFACTS_CLEARED, 'true');
  assert.notEqual(process.env.MINIFASNET_ARTIFACTS_CLEARED, 'true');

  const identity = await prisma.$queryRaw<Array<{ databaseName: string; serverVersion: string }>>(Prisma.sql`
    SELECT current_database() AS "databaseName", current_setting('server_version') AS "serverVersion"
  `);
  assert.equal(identity.length, 1);
  assert.equal(identity[0].databaseName, new URL(disposableUrl).pathname.slice(1));
  console.log(`[DB] host=127.0.0.1 database=${identity[0].databaseName} PostgreSQL=${identity[0].serverVersion}`);

  const suffix = randomUUID().replace(/-/g, '').slice(0, 12);
  const userIds: string[] = [];
  const sessionIds: string[] = [];
  const directClient = new PrismaClient({ datasources: { db: { url: disposableUrl } }, log: ['error'] });
  let triggerInstalled = false;
  let assertionsPassed = 0;
  const check = async (label: string, assertion: () => Promise<void> | void): Promise<void> => {
    await assertion();
    assertionsPassed += 1;
    console.log(`[PASS] ${label}`);
  };

  const makeUser = async (name: string, role: 'CADET' | 'SENIOR', platoonName = 'Alpha'): Promise<SyntheticUser> => {
    const id = `bio-it-${suffix}-${name}`;
    userIds.push(id);
    const row = await prisma.user.create({ data: {
      id,
      fullName: `Synthetic ${name}`,
      regimentalNumber: `SYN-${suffix}-${name}`,
      collegeRollNumber: `ROLL-${suffix}-${name}`,
      email: `${name}-${suffix}@example.invalid`,
      year: 'Test Year',
      branch: 'Synthetic Test Branch',
      platoonName,
      passwordHash: 'synthetic-test-only-not-a-password-hash',
      role,
      status: 'ACTIVE',
    }, select: { id: true, fullName: true, role: true } });
    return { id: row.id, fullName: row.fullName, role: row.role as 'CADET' | 'SENIOR' };
  };

  const createSession = async (operator: SyntheticUser, name: string): Promise<{ id: string; leaseToken: string }> => {
    const id = `bio-it-${suffix}-session-${name}`;
    const leaseToken = `synthetic-lease-${suffix}-${name}`;
    sessionIds.push(id);
    await prisma.trainingSession.create({ data: {
      id,
      title: 'Synthetic persistence test session',
      activity: 'Synthetic test only',
      timing: 'test window',
      location: 'Disposable local test database',
      focus: 'Persistence integration',
      conductedBy: operator.fullName,
      creatorRole: operator.role,
      targetPlatoon: 'Alpha',
      status: 'ACTIVE',
      activeOperatorId: operator.id,
      operatorLeaseToken: leaseToken,
      operatorLockedAt: new Date(),
      operatorLockExpiresAt: new Date(Date.now() + 10 * 60_000),
      expectedCount: 1,
    } });
    return { id, leaseToken };
  };

  const createConsent = async (cadetId: string, opts: { policyVersion?: string; policyTextHash?: string; revoked?: boolean } = {}): Promise<Consent> => {
    const consentedAt = new Date(Date.now() - 1000);
    const row = await prisma.biometricConsent.create({ data: {
      id: `bio-it-${suffix}-consent-${cadetId.split('-').at(-1)}`,
      subjectCadetId: cadetId,
      purpose: 'ATTENDANCE_1_TO_N',
      providerType: 'SUBJECT',
      policyVersion: opts.policyVersion || BIOMETRIC_1_TO_N_POLICY_VERSION,
      policyTextHash: opts.policyTextHash || BIOMETRIC_1_TO_N_POLICY_HASH,
      consentedAt,
      ...(opts.revoked ? { revokedAt: new Date(), revokedByUserId: cadetId, revocationReason: 'synthetic integration fixture' } : {}),
    } });
    return { id: row.id, subjectCadetId: row.subjectCadetId, consentedAt: row.consentedAt, policyVersion: row.policyVersion, policyTextHash: row.policyTextHash, revokedAt: row.revokedAt };
  };

  const createEnrollmentFixture = async (cadetId: string, consent: Consent, opts: { providerId?: string; descriptorFormat?: string } = {}) => {
    const encryptedTemplate = makePayload(cadetId, consent, opts.descriptorFormat || BIOMETRIC_DESCRIPTOR_FORMAT);
    await prisma.biometricEnrollment.create({ data: {
      cadetId,
      consentGrantId: consent.id,
      status: 'ENROLLED',
      encryptedTemplate,
      providerId: opts.providerId || FACE_API_PROVIDER_ID,
      qualityScore: 0.91,
      enrolledByUserId: cadetId,
      enrolledAt: new Date(),
    } });
    return encryptedTemplate;
  };

  const attemptPersist = async (cadet: SyntheticUser, consent: Consent, encryptedTemplate = makePayload(cadet.id, consent)) =>
    prisma.$transaction((tx) => persistFaceApiEnrollmentInTransaction(tx, {
      cadetId: cadet.id,
      consentGrantId: consent.id,
      actor: { id: cadet.id, role: 'CADET', fullName: cadet.fullName },
      encryptedTemplate,
      qualityScore: 0.93,
      enrolledAt: new Date(),
      auditAction: 'BIOMETRIC_FACE_ENROLLED_BY_SUBJECT',
    }), { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

  try {
    const operator = await makeUser('operator', 'SENIOR');
    const outsider = await makeUser('outsider', 'SENIOR');
    const cadet = await makeUser('eligible', 'CADET');
    const revokedCadet = await makeUser('revoked', 'CADET');
    const staleCadet = await makeUser('stale', 'CADET');
    const wrongProviderCadet = await makeUser('wrong-provider', 'CADET');
    const wrongFormatCadet = await makeUser('wrong-format', 'CADET');

    await prisma.seniorAssignment.createMany({ data: [cadet, revokedCadet, staleCadet, wrongProviderCadet, wrongFormatCadet].map((subject) => ({ seniorId: operator.id, cadetId: subject.id })) });
    const consent = await createConsent(cadet.id);
    const revokedConsent = await createConsent(revokedCadet.id, { revoked: true });
    const staleConsent = await createConsent(staleCadet.id, { policyVersion: 'expired-policy-fixture', policyTextHash: '0'.repeat(64) });
    const wrongProviderConsent = await createConsent(wrongProviderCadet.id);
    const wrongFormatConsent = await createConsent(wrongFormatCadet.id);

    await check('synthetic FaceAPI enrollment persists only encrypted template rows under the shared lifecycle lock', async () => {
      await attemptPersist(cadet, consent);
      const [enrollment, legacyTemplate, audit] = await Promise.all([
        prisma.biometricEnrollment.findUnique({ where: { cadetId: cadet.id } }),
        prisma.biometricTemplate.findUnique({ where: { cadetId: cadet.id } }),
        prisma.auditLog.findFirst({ where: { targetId: cadet.id, action: 'BIOMETRIC_FACE_ENROLLED_BY_SUBJECT' } }),
      ]);
      assert.ok(enrollment?.encryptedTemplate);
      assert.equal(enrollment?.status, 'ENROLLED');
      assert.equal(enrollment?.consentGrantId, consent.id);
      assert.equal(enrollment?.providerId, FACE_API_PROVIDER_ID);
      assert.ok(legacyTemplate?.descriptor.startsWith('nccbio:v1:'));
      assert.ok(!legacyTemplate?.descriptor.includes('0,0,0'));
      assert.equal(audit?.details && JSON.parse(audit.details).rawFramesPersisted, false);
    });

    await check('revoked and stale-policy consent cannot persist enrollment', async () => {
      await assert.rejects(attemptPersist(revokedCadet, revokedConsent), (error: any) => error.code === 'ACTIVE_SUBJECT_CONSENT_REQUIRED');
      await assert.rejects(attemptPersist(staleCadet, staleConsent), (error: any) => error.code === 'ACTIVE_SUBJECT_CONSENT_REQUIRED');
      assert.equal(await prisma.biometricEnrollment.count({ where: { cadetId: { in: [revokedCadet.id, staleCadet.id] } } }), 0);
    });

    const encryptedWrongProvider = await createEnrollmentFixture(wrongProviderCadet.id, wrongProviderConsent, { providerId: 'unapproved-provider-fixture' });
    await createEnrollmentFixture(staleCadet.id, staleConsent);
    const encryptedWrongFormat = await createEnrollmentFixture(wrongFormatCadet.id, wrongFormatConsent, { descriptorFormat: SFACE_DESCRIPTOR_FORMAT });
    const keyring = { activeKeyId: 'integration-fixture', keys: { 'integration-fixture': Buffer.alloc(32, 47) } };
    let rosterResult: Awaited<ReturnType<typeof loadFaceApiRosterTemplates>> | undefined;
    await check('roster retrieval returns only current, active FaceAPI metadata and decrypts the selected synthetic record', async () => {
      rosterResult = await loadFaceApiRosterTemplates(prisma, [cadet.id, revokedCadet.id, staleCadet.id, wrongProviderCadet.id, wrongFormatCadet.id], keyring);
      assert.equal(rosterResult.candidateEnrollmentCount, 3, 'only non-revoked FaceAPI-provider candidates are queried');
      assert.deepEqual(rosterResult.enrollments.map((row) => row.cadetId), [cadet.id]);
      assert.deepEqual(rosterResult.templates.map((row) => row.cadetId), [cadet.id]);
      assert.equal(rosterResult.bindingByCadet.get(cadet.id)?.consentGrantId, consent.id);
      const match = matchFaceApiDescriptor(rosterResult.templates[0].descriptor, rosterResult.templates);
      assert.equal(match.matched, true);
      if (match.matched) assert.equal(match.cadetId, cadet.id);
      rosterResult.templates.forEach((entry) => entry.descriptor.fill(0));
    });
    assert.ok(encryptedWrongProvider.startsWith('nccbio:v1:'));
    assert.ok(encryptedWrongFormat.startsWith('nccbio:v1:'));

    await check('active enrollment overwrite is rejected without replacing its encrypted value', async () => {
      const before = await prisma.biometricEnrollment.findUniqueOrThrow({ where: { cadetId: cadet.id }, select: { encryptedTemplate: true } });
      await assert.rejects(attemptPersist(cadet, consent), (error: any) => error.code === 'ACTIVE_ENROLLMENT_ALREADY_EXISTS');
      const after = await prisma.biometricEnrollment.findUniqueOrThrow({ where: { cadetId: cadet.id }, select: { encryptedTemplate: true } });
      assert.equal(after.encryptedTemplate, before.encryptedTemplate);
    });

    const session = await createSession(operator, 'single');
    const enrollment = await prisma.biometricEnrollment.findUniqueOrThrow({ where: { cadetId: cadet.id } });
    const trustedBinding = bindingFor(cadet.id, enrollment.id, consent.id, enrollment.encryptedTemplate!);
    const keyringForFixture = loadBiometricKeyring({
      BIOMETRIC_ENCRYPTION_KEYS: JSON.stringify({ 'integration-fixture': Buffer.alloc(32, 47).toString('base64') }),
      BIOMETRIC_ENCRYPTION_ACTIVE_KEY_ID: 'integration-fixture',
    } as NodeJS.ProcessEnv);
    assert.equal(keyringForFixture.activeKeyId, 'integration-fixture');

    await check('session/operator authorization rejects a cadet and an unassigned Senior before writing', async () => {
      const cadetResponse = response();
      await recordVerifiedBiometricAttendance(attendanceRequest(session.id, cadet), cadetResponse as any, {
        cadetId: cadet.id, confidenceScore: 0.99, providerId: FACE_API_PROVIDER_ID,
        livenessOutcome: 'SYNTHETIC_PAD_PASSED_2_OF_3', leaseToken: session.leaseToken, verificationBinding: trustedBinding,
      } as any);
      assert.equal(cadetResponse.statusCode, 403);
      const outsiderResponse = response();
      await recordVerifiedBiometricAttendance(attendanceRequest(session.id, outsider), outsiderResponse as any, {
        cadetId: cadet.id, confidenceScore: 0.99, providerId: FACE_API_PROVIDER_ID,
        livenessOutcome: 'SYNTHETIC_PAD_PASSED_2_OF_3', leaseToken: session.leaseToken, verificationBinding: trustedBinding,
      } as any);
      assert.ok([403, 404].includes(outsiderResponse.statusCode));
      assert.equal(await prisma.trainingAttendance.count({ where: { sessionId: session.id } }), 0);
    });

    const matchedDecisions = [
      { verdict: 'MATCH', pad_passed: true, matched_subject: cadet.id, confidence: 0.99, margin: 0.2, quality_score: 0.9, liveness_score: 0.9 },
      { verdict: 'MATCH', pad_passed: true, matched_subject: cadet.id, confidence: 0.98, margin: 0.2, quality_score: 0.9, liveness_score: 0.9 },
      { verdict: 'NO_MATCH', pad_passed: true, matched_subject: null, confidence: 0.1, margin: 0.01, quality_score: 0.9, liveness_score: 0.9 },
    ];
    const syntheticConsensus = evaluateRosterIdentificationConsensus(matchedDecisions);
    assert.equal(syntheticConsensus.accepted, true);
    if (!syntheticConsensus.accepted) throw new Error('Synthetic identification fixture did not reach the attendance writer.');

    await check('mocked PAD spoof evidence vetoes the entire synthetic scan and produces no attendance row', async () => {
      const spoofed = evaluateRosterIdentificationConsensus([
        matchedDecisions[0],
        matchedDecisions[1],
        { verdict: 'SPOOF_SUSPECTED', pad_passed: false, matched_subject: null, confidence: null, margin: null, quality_score: null, liveness_score: 0.1 },
      ]);
      assert.deepEqual(spoofed, { accepted: false, votes: 0, confidence: null, reason: 'SPOOF_VETO' });
      assert.equal(await prisma.trainingAttendance.count({ where: { sessionId: session.id } }), 0);
    });

    await check('synthetic accepted identification commits through the canonical attendance writer and increments the session counter once', async () => {
      const result = response();
      await recordVerifiedBiometricAttendance(attendanceRequest(session.id, operator), result as any, {
        cadetId: syntheticConsensus.cadetId,
        confidenceScore: syntheticConsensus.confidence,
        providerId: FACE_API_PROVIDER_ID,
        livenessOutcome: 'MOCKED_PAD_PASSED_2_OF_3',
        leaseToken: session.leaseToken,
        requiredCadetStatus: 'ACTIVE',
        verificationBinding: trustedBinding,
      } as any);
      assert.equal(result.statusCode, 200);
      await waitForNotificationRows(session.id, 2);
      assert.equal(result.body.record.cadet.id, cadet.id);
      const record = await prisma.trainingAttendance.findUnique({ where: { sessionId_cadetId: { sessionId: session.id, cadetId: cadet.id } } });
      assert.equal(record?.verificationMethod, 'BIOMETRIC_PROVIDER');
      assert.equal(record?.verificationStatus, 'VERIFIED');
      assert.equal(await prisma.biometricVerificationAttempt.count({ where: { sessionId: session.id, matchedCadetId: cadet.id } }), 1);
      assert.equal((await prisma.trainingSession.findUniqueOrThrow({ where: { id: session.id } })).presentCount, 1);
    });

    await check('sequential duplicate attendance is rejected and does not increment the session count', async () => {
      const result = response();
      await recordVerifiedBiometricAttendance(attendanceRequest(session.id, operator), result as any, {
        cadetId: cadet.id, confidenceScore: 0.99, providerId: FACE_API_PROVIDER_ID,
        livenessOutcome: 'MOCKED_PAD_PASSED_2_OF_3', leaseToken: session.leaseToken, verificationBinding: trustedBinding,
      } as any);
      assert.equal(result.statusCode, 409);
      assert.equal(result.body.code, 'ALREADY_MARKED');
      assert.equal(await prisma.trainingAttendance.count({ where: { sessionId: session.id, cadetId: cadet.id } }), 1);
      assert.equal((await prisma.trainingSession.findUniqueOrThrow({ where: { id: session.id } })).presentCount, 1);
    });

    await check('exact enrollment ID, consent grant ID, and encrypted-template fingerprint are rechecked in the attendance transaction', async () => {
      const bindingSession = await createSession(operator, 'binding');
      for (const altered of [
        { ...trustedBinding, enrollmentId: 'synthetic-wrong-enrollment-id' },
        { ...trustedBinding, consentGrantId: 'synthetic-wrong-consent-id' },
        { ...trustedBinding, encryptedTemplateSha256: 'f'.repeat(64) },
      ]) {
        const result = response();
        await recordVerifiedBiometricAttendance(attendanceRequest(bindingSession.id, operator), result as any, {
          cadetId: cadet.id, confidenceScore: 0.99, providerId: FACE_API_PROVIDER_ID,
          livenessOutcome: 'MOCKED_PAD_PASSED_2_OF_3', leaseToken: bindingSession.leaseToken, verificationBinding: altered,
        } as any);
        assert.equal(result.statusCode, 409);
        assert.equal(result.body.code, 'BIOMETRIC_CONSENT_OR_ENROLLMENT_REVOKED');
      }
      assert.equal(await prisma.trainingAttendance.count({ where: { sessionId: bindingSession.id } }), 0);
      assert.equal((await prisma.trainingSession.findUniqueOrThrow({ where: { id: bindingSession.id } })).presentCount, 0);
    });

    await check('concurrent duplicate scans commit one attendance row and one counter increment', async () => {
      const concurrentSession = await createSession(operator, 'concurrent');
      const calls = [0, 1].map(() => {
        const result = response();
        return recordVerifiedBiometricAttendance(attendanceRequest(concurrentSession.id, operator), result as any, {
          cadetId: cadet.id, confidenceScore: 0.99, providerId: FACE_API_PROVIDER_ID,
          livenessOutcome: 'MOCKED_PAD_PASSED_2_OF_3', leaseToken: concurrentSession.leaseToken, verificationBinding: trustedBinding,
        } as any).then(() => result);
      });
      const results = await Promise.all(calls);
      assert.deepEqual(results.map((entry) => entry.statusCode).sort(), [200, 409]);
      await waitForNotificationRows(concurrentSession.id, 2);
      assert.equal(await prisma.trainingAttendance.count({ where: { sessionId: concurrentSession.id, cadetId: cadet.id } }), 1);
      assert.equal(await prisma.biometricVerificationAttempt.count({ where: { sessionId: concurrentSession.id, matchedCadetId: cadet.id } }), 1);
      assert.equal((await prisma.trainingSession.findUniqueOrThrow({ where: { id: concurrentSession.id } })).presentCount, 1);
    });

    await check('attendance transaction rolls back the attempt, attendance, audit and counter after a database write failure', async () => {
      const rollbackSession = await createSession(operator, 'rollback');
      await prisma.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION public.ncc_bio_it_fail_attendance() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          RAISE EXCEPTION 'synthetic disposable integration failure';
        END;
        $$;
      `);
      triggerInstalled = true;
      await prisma.$executeRawUnsafe(`CREATE TRIGGER ncc_bio_it_fail_attendance_before_insert BEFORE INSERT ON public."TrainingAttendance" FOR EACH ROW EXECUTE FUNCTION public.ncc_bio_it_fail_attendance()`);
      const result = response();
      await recordVerifiedBiometricAttendance(attendanceRequest(rollbackSession.id, operator), result as any, {
        cadetId: cadet.id, confidenceScore: 0.99, providerId: FACE_API_PROVIDER_ID,
        livenessOutcome: 'MOCKED_PAD_PASSED_2_OF_3', leaseToken: rollbackSession.leaseToken, verificationBinding: trustedBinding,
      } as any);
      await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS ncc_bio_it_fail_attendance_before_insert ON public."TrainingAttendance"');
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS public.ncc_bio_it_fail_attendance()');
      triggerInstalled = false;
      assert.equal(result.statusCode, 500);
      assert.equal(result.body.success, false);
      assert.equal(await prisma.trainingAttendance.count({ where: { sessionId: rollbackSession.id } }), 0);
      assert.equal(await prisma.biometricVerificationAttempt.count({ where: { sessionId: rollbackSession.id } }), 0);
      const persistedSession = await prisma.trainingSession.findUniqueOrThrow({ where: { id: rollbackSession.id } });
      assert.equal(persistedSession.presentCount, 0);
      assert.ok(persistedSession.operatorLockExpiresAt && persistedSession.operatorLockExpiresAt > new Date());
    });

    await check('withdrawal waits on the actual PostgreSQL lifecycle lock, then revokes consent and removes template state', async () => {
      let releaseLock!: () => void;
      let signalAcquired!: () => void;
      const release = new Promise<void>((resolve) => { releaseLock = resolve; });
      const acquired = new Promise<void>((resolve) => { signalAcquired = resolve; });
      const lockHolder = directClient.$transaction(async (tx) => {
        assert.equal(await lockBiometricSubjectLifecycle(tx, cadet.id), true);
        signalAcquired();
        await release;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      await acquired;

      const withdrawalResponse = response();
      let withdrawalSettled = false;
      const withdrawal = withdrawBiometricConsentAndEnrollment({
        user: { id: cadet.id, role: 'CADET', fullName: cadet.fullName },
        body: { purpose: 'ATTENDANCE_1_TO_N' },
        query: {},
      } as any, withdrawalResponse as any).finally(() => { withdrawalSettled = true; });
      assert.equal(await waitForPostgresLock(directClient), true, 'withdrawal should be blocked in PostgreSQL while the lifecycle lock is held');
      assert.equal(withdrawalSettled, false);
      releaseLock();
      await lockHolder;
      await withdrawal;
      assert.equal(withdrawalResponse.statusCode, 200);
      assert.equal(withdrawalResponse.body.enrollmentStatus, 'REVOKED');
      const [revoked, enrollmentAfterWithdrawal, legacyAfterWithdrawal] = await Promise.all([
        prisma.biometricConsent.findUniqueOrThrow({ where: { id: consent.id } }),
        prisma.biometricEnrollment.findUnique({ where: { cadetId: cadet.id } }),
        prisma.biometricTemplate.findUnique({ where: { cadetId: cadet.id } }),
      ]);
      assert.ok(revoked.revokedAt);
      assert.equal(enrollmentAfterWithdrawal?.status, 'REVOKED');
      assert.equal(enrollmentAfterWithdrawal?.encryptedTemplate, null);
      assert.equal(legacyAfterWithdrawal, null);
    });

    await check('real automatic-identification controller remains denied before database access while policy/provider gates are closed', async () => {
      const result = response();
      await identifyAndMarkAttendance({ user: { id: operator.id, role: operator.role, fullName: operator.fullName }, params: { sessionId: session.id }, body: {}, files: [] } as any, result as any);
      assert.equal(result.statusCode, 503);
      assert.equal(result.body.code, 'BIOMETRIC_PROVIDER_NOT_CLEARED');
    });

    assert.equal(assertionsPassed, 13);
    console.log(`[RESULT] ${assertionsPassed} PostgreSQL persistence scenarios passed; recognition/PAD were synthetic mocks only.`);
    console.log('[LIMIT] Consent has no expiresAt column; stale policy version/hash is rejected, but time-based grant expiry is not represented by the current schema.');
  } finally {
    if (triggerInstalled) {
      await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS ncc_bio_it_fail_attendance_before_insert ON public."TrainingAttendance"').catch(() => undefined);
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS public.ncc_bio_it_fail_attendance()').catch(() => undefined);
    }
    try {
      await prisma.$transaction(async (tx) => {
        await tx.trainingAttendance.deleteMany({ where: { sessionId: { in: sessionIds } } });
        await tx.biometricVerificationAttempt.deleteMany({ where: { sessionId: { in: sessionIds } } });
        await tx.trainingSession.deleteMany({ where: { id: { in: sessionIds } } });
        await tx.biometricTemplate.deleteMany({ where: { cadetId: { in: userIds } } });
        await tx.biometricEnrollment.deleteMany({ where: { cadetId: { in: userIds } } });
        await tx.biometricConsent.deleteMany({ where: { subjectCadetId: { in: userIds } } });
        await tx.attendanceNotification.deleteMany({ where: { sessionId: { in: sessionIds } } });
        await tx.seniorAssignment.deleteMany({ where: { OR: [{ seniorId: { in: userIds } }, { cadetId: { in: userIds } }] } });
        await tx.auditLog.deleteMany({ where: { OR: [{ actorId: { in: userIds } }, { targetId: { in: userIds } }] } });
        await tx.user.deleteMany({ where: { id: { in: userIds } } });
      });
      const remaining = await Promise.all([
        prisma.user.count({ where: { id: { in: userIds } } }),
        prisma.trainingSession.count({ where: { id: { in: sessionIds } } }),
        prisma.biometricConsent.count({ where: { subjectCadetId: { in: userIds } } }),
        prisma.biometricEnrollment.count({ where: { cadetId: { in: userIds } } }),
        prisma.biometricTemplate.count({ where: { cadetId: { in: userIds } } }),
        prisma.trainingAttendance.count({ where: { sessionId: { in: sessionIds } } }),
        prisma.biometricVerificationAttempt.count({ where: { sessionId: { in: sessionIds } } }),
        prisma.attendanceNotification.count({ where: { sessionId: { in: sessionIds } } }),
      ]);
      assert.ok(remaining.every((count) => count === 0), 'all synthetic integration records are removed in finally cleanup');
      console.log('[CLEANUP] Synthetic users, consents, enrollments, templates, sessions, attendance, and attempts removed.');
    } finally {
      await directClient.$disconnect();
      await prisma.$disconnect();
    }
  }
}

void run().catch((error) => {
  console.error('Disposable PostgreSQL biometric persistence integration failed:', error);
  process.exitCode = 1;
});
