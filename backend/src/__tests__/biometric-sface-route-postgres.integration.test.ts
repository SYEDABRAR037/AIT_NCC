import './test-isolation-guard';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { Prisma } from '@prisma/client';
import { prisma } from '../db';
import { DISPOSABLE_DB_CONFIRMATION, validateDisposableTestDatabase } from '../databaseSafety';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const vector = (): number[] => [1, ...new Array(127).fill(0)];
const hostedMarkers = [
  'RENDER', 'RENDER_SERVICE_ID', 'VERCEL', 'VERCEL_ENV', 'NETLIFY', 'CONTEXT',
  'AWS_EXECUTION_ENV', 'AWS_LAMBDA_FUNCTION_NAME', 'K_SERVICE', 'GAE_ENV', 'DYNO',
  'WEBSITE_INSTANCE_ID', 'FLY_APP_NAME', 'RAILWAY_ENVIRONMENT',
];

type Decision = Record<string, unknown>;
type FrameMutation = 'consent-binding' | 'template-fingerprint' | 'enrollment-revoked' | null;

function assertTestOnlyDisposableTarget(): string {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.PURE_MOCK_TEST, 'true');
  for (const marker of hostedMarkers) assert.equal(process.env[marker], undefined, `hosted marker ${marker} forbids test-scoped gate injection`);
  for (const flag of ['BIOMETRICS_ENABLED', 'FACE_MODEL_ARTIFACTS_CLEARED', 'PAD_MODEL_ARTIFACTS_CLEARED']) {
    assert.notEqual(process.env[flag], 'true', `${flag} must remain closed`);
  }
  const url = process.env.DISPOSABLE_TEST_DATABASE_URL || '';
  validateDisposableTestDatabase(url);
  const target = new URL(url);
  assert.equal(target.hostname, '127.0.0.1');
  assert.match(target.pathname.slice(1), /^ncc_biometric_test_[a-z0-9_]+$/);
  assert.equal(process.env.DATABASE_URL, url);
  assert.equal(process.env.DIRECT_URL, url);
  assert.equal(process.env.ALLOW_DISPOSABLE_TEST_DB, 'true');
  assert.equal(process.env.NCC_DISPOSABLE_DB_CONFIRMATION, DISPOSABLE_DB_CONFIRMATION);
  return url;
}

function pass(label: string): void { console.log(`[PASS] ${label}`); }

async function run(): Promise<void> {
  const databaseUrl = assertTestOnlyDisposableTarget();
  process.env.JWT_SECRET = randomBytes(48).toString('hex');
  process.env.ATTENDANCE_NOTIF_MODE = 'TEST';
  process.env.BIOMETRIC_ENCRYPTION_ACTIVE_KEY_ID = 'sface-route-key';
  process.env.BIOMETRIC_ENCRYPTION_KEYS = JSON.stringify({ 'sface-route-key': Buffer.alloc(32, 81).toString('base64') });

  const identity = await prisma.$queryRaw<Array<{ database: string; serverVersion: string }>>(Prisma.sql`
    SELECT current_database() AS database, current_setting('server_version') AS "serverVersion"
  `);
  assert.equal(identity[0]?.database, new URL(databaseUrl).pathname.slice(1));
  console.log(`[DB] loopback=127.0.0.1 database=${identity[0].database} PostgreSQL=${identity[0].serverVersion}`);

  const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
  const operatorId = `sface-route-${suffix}-senior`;
  const outsiderId = `sface-route-${suffix}-outsider`;
  const unassignedId = `sface-route-${suffix}-unassigned`;
  const cadetId = `sface-route-${suffix}-cadet`;
  const cadetTwoId = `sface-route-${suffix}-cadet-two`;
  const sessionId = `sface-route-${suffix}-session`;
  const operatorSessionIds: string[] = [];
  const testSessionIds: string[] = [sessionId];
  let server: any;
  let inferenceCalls = 0;
  let framePlan: Decision[] = [];
  let mutationPlan: FrameMutation = null;
  let mutationApplied = false;
  let failInference = false;
  const plansByCadet = new Map<string, Decision[]>();

  const policyModule = require('../services/biometricConsentPolicy.service') as Record<string, any>;
  const runtimeModule = require('../services/biometricRuntimePolicy.service') as Record<string, any>;
  const faceClient = require('../services/localFaceService.client') as Record<string, any>;
  const actualPolicyPublished = Object.getOwnPropertyDescriptor(policyModule, 'BIOMETRIC_1_TO_N_POLICY_PUBLISHED');
  const actualRuntimeCheck = Object.getOwnPropertyDescriptor(runtimeModule, 'isLocalBiometricVolunteerRuntime');
  const actualFaceClient = {
    volunteerEnabled: Object.getOwnPropertyDescriptor(faceClient, 'isLocalBiometricVolunteerEnabled'),
    inferenceEnabled: Object.getOwnPropertyDescriptor(faceClient, 'isBiometricInferenceRuntimeEnabled'),
    serviceReady: Object.getOwnPropertyDescriptor(faceClient, 'isLocalSFaceServiceReady'),
    identifyFrames: Object.getOwnPropertyDescriptor(faceClient, 'identifySFaceRosterFrames'),
  };
  let providerGateLayer: any;
  let actualProviderGateHandler: any;
  const setTestExport = (module: Record<string, any>, name: string, value: unknown) => {
    // TypeScript compiles exported constants/functions to getter-only module
    // properties. Replacing them with assignment silently did nothing; use a
    // process-local configurable descriptor and restore it in finally.
    Object.defineProperty(module, name, { configurable: true, enumerable: true, writable: true, value });
  };

  try {
    const [operator, outsider, unassigned, cadet, cadetTwo] = await Promise.all([
      prisma.user.create({ data: {
        id: operatorId, fullName: 'Synthetic Route Senior', regimentalNumber: `SFACE-ROUTE-${suffix}-OP`,
        collegeRollNumber: `SFACE-ROUTE-ROLL-${suffix}-OP`, email: `sface-route-op-${suffix}@example.invalid`,
        year: 'Synthetic', branch: 'Synthetic', platoonName: 'Alpha', passwordHash: 'synthetic-only',
        role: 'SENIOR', status: 'ACTIVE', emailVerified: true,
      } }),
      prisma.user.create({ data: {
        id: outsiderId, fullName: 'Synthetic Unassigned Senior', regimentalNumber: `SFACE-ROUTE-${suffix}-OUT`,
        collegeRollNumber: `SFACE-ROUTE-ROLL-${suffix}-OUT`, email: `sface-route-out-${suffix}@example.invalid`,
        year: 'Synthetic', branch: 'Synthetic', platoonName: 'Bravo', passwordHash: 'synthetic-only',
        role: 'SENIOR', status: 'ACTIVE', emailVerified: true,
      } }),
      prisma.user.create({ data: {
        id: unassignedId, fullName: 'Synthetic Unassigned Operator', regimentalNumber: `SFACE-ROUTE-${suffix}-UNASSIGNED`,
        collegeRollNumber: `SFACE-ROUTE-ROLL-${suffix}-UNASSIGNED`, email: `sface-route-unassigned-${suffix}@example.invalid`,
        year: 'Synthetic', branch: 'Synthetic', platoonName: 'Charlie', passwordHash: 'synthetic-only',
        role: 'SENIOR', status: 'ACTIVE', emailVerified: true,
      } }),
      prisma.user.create({ data: {
        id: cadetId, fullName: 'Synthetic Route Cadet', regimentalNumber: `SFACE-ROUTE-${suffix}-CADET`,
        collegeRollNumber: `SFACE-ROUTE-ROLL-${suffix}-CADET`, email: `sface-route-cadet-${suffix}@example.invalid`,
        year: 'Synthetic', branch: 'Synthetic', platoonName: 'Alpha', passwordHash: 'synthetic-only',
        role: 'CADET', status: 'ACTIVE', emailVerified: true,
      } }),
      prisma.user.create({ data: {
        id: cadetTwoId, fullName: 'Synthetic Route Cadet Two', regimentalNumber: `SFACE-ROUTE-${suffix}-CADET2`,
        collegeRollNumber: `SFACE-ROUTE-ROLL-${suffix}-CADET2`, email: `sface-route-cadet2-${suffix}@example.invalid`,
        year: 'Synthetic', branch: 'Synthetic', platoonName: 'Bravo', passwordHash: 'synthetic-only',
        role: 'CADET', status: 'ACTIVE', emailVerified: true,
      } }),
    ]);
    await prisma.seniorAssignment.create({ data: { seniorId: operator.id, cadetId: cadet.id } });
    await prisma.seniorAssignment.create({ data: { seniorId: outsider.id, cadetId: cadetTwo.id } });

    const { BIOMETRIC_1_TO_N_POLICY_HASH, BIOMETRIC_1_TO_N_POLICY_VERSION } = policyModule;
    const { SFACE_DESCRIPTOR_FORMAT, buildBiometricPayload, encryptBiometricPayload } = require('../services/biometricCrypto.service') as typeof import('../services/biometricCrypto.service');
    const { SFACE_MODEL_NAME, SFACE_MODEL_VERSION, SFACE_PROVIDER_ID } = require('../services/sfaceRecognition.service') as typeof import('../services/sfaceRecognition.service');
    const { persistSFaceEnrollmentInTransaction } = require('../services/biometricEnrollmentPersistence.service') as typeof import('../services/biometricEnrollmentPersistence.service');
    const { Prisma: PrismaNamespace } = require('@prisma/client') as typeof import('@prisma/client');

    const consent = await prisma.biometricConsent.create({ data: {
      id: `sface-route-${suffix}-consent`, subjectCadetId: cadet.id, purpose: 'ATTENDANCE_1_TO_N',
      providerType: 'SUBJECT', policyVersion: BIOMETRIC_1_TO_N_POLICY_VERSION,
      policyTextHash: BIOMETRIC_1_TO_N_POLICY_HASH, consentedAt: new Date(Date.now() - 1_000),
    } });
    const keyring = { activeKeyId: 'sface-route-key', keys: { 'sface-route-key': Buffer.alloc(32, 81) } };
    const payload = buildBiometricPayload(vector(), cadet.id, { id: cadet.id, role: 'CADET' }, {
      modelName: SFACE_MODEL_NAME,
      modelVersion: SFACE_MODEL_VERSION,
      consentPolicyVersion: BIOMETRIC_1_TO_N_POLICY_VERSION,
    }, SFACE_DESCRIPTOR_FORMAT, 'ATTENDANCE_1_TO_N');
    payload.captureStatus = 'SERVER_VERIFIED';
    payload.consent = {
      purpose: 'ATTENDANCE_1_TO_N', policyVersion: consent.policyVersion,
      consentedAt: consent.consentedAt.toISOString(), subjectId: cadet.id,
      recordedById: cadet.id, recordedByRole: 'CADET',
    };
    const encryptedTemplate = encryptBiometricPayload(payload, cadet.id, keyring);
    await prisma.$transaction((tx) => persistSFaceEnrollmentInTransaction(tx, {
      cadetId: cadet.id,
      consentGrantId: consent.id,
      actor: { id: cadet.id, role: 'CADET', fullName: cadet.fullName },
      encryptedTemplate,
      qualityScore: 0.92,
      enrolledAt: new Date(),
      auditAction: 'BIOMETRIC_FACE_ENROLLED_BY_SUBJECT',
    }), { isolationLevel: PrismaNamespace.TransactionIsolationLevel.Serializable });

    const consentTwo = await prisma.biometricConsent.create({ data: {
      id: `sface-route-${suffix}-consent-two`, subjectCadetId: cadetTwo.id, purpose: 'ATTENDANCE_1_TO_N',
      providerType: 'SUBJECT', policyVersion: BIOMETRIC_1_TO_N_POLICY_VERSION,
      policyTextHash: BIOMETRIC_1_TO_N_POLICY_HASH, consentedAt: new Date(Date.now() - 1_000),
    } });
    const payloadTwo = buildBiometricPayload(vector(), cadetTwo.id, { id: cadetTwo.id, role: 'CADET' }, {
      modelName: SFACE_MODEL_NAME, modelVersion: SFACE_MODEL_VERSION,
      consentPolicyVersion: BIOMETRIC_1_TO_N_POLICY_VERSION,
    }, SFACE_DESCRIPTOR_FORMAT, 'ATTENDANCE_1_TO_N');
    payloadTwo.captureStatus = 'SERVER_VERIFIED';
    payloadTwo.consent = { purpose: 'ATTENDANCE_1_TO_N', policyVersion: consentTwo.policyVersion,
      consentedAt: consentTwo.consentedAt.toISOString(), subjectId: cadetTwo.id,
      recordedById: cadetTwo.id, recordedByRole: 'CADET' };
    const encryptedTemplateTwo = encryptBiometricPayload(payloadTwo, cadetTwo.id, keyring);
    await prisma.$transaction((tx) => persistSFaceEnrollmentInTransaction(tx, {
      cadetId: cadetTwo.id, consentGrantId: consentTwo.id,
      actor: { id: cadetTwo.id, role: 'CADET', fullName: cadetTwo.fullName },
      encryptedTemplate: encryptedTemplateTwo, qualityScore: 0.92, enrolledAt: new Date(),
      auditAction: 'BIOMETRIC_FACE_ENROLLED_BY_SUBJECT',
    }), { isolationLevel: PrismaNamespace.TransactionIsolationLevel.Serializable });

    const session = await prisma.trainingSession.create({ data: {
      id: sessionId, title: 'Synthetic authenticated 1:N session', activity: 'Synthetic only', timing: 'test',
      location: 'Disposable loopback database', focus: 'Synthetic route integration', conductedBy: operator.fullName,
      creatorRole: 'SENIOR', targetPlatoon: 'All Cadets', status: 'ACTIVE', date: new Date(),
      activeOperatorId: operator.id, operatorLeaseToken: `sface-route-lease-${suffix}`,
      operatorLockedAt: new Date(), operatorLockExpiresAt: new Date(Date.now() + 5 * 60_000), expectedCount: 1,
    } });
    const secondSessionId = `sface-route-${suffix}-second-operator-session`;
    const secondLease = `sface-route-lease-${suffix}-second-operator`;
    testSessionIds.push(secondSessionId);
    await prisma.trainingSession.create({ data: {
      id: secondSessionId, title: 'Synthetic second operator session', activity: 'Synthetic only', timing: 'test',
      location: 'Disposable loopback database', focus: 'Synthetic route isolation', conductedBy: outsider.fullName,
      creatorRole: 'SENIOR', targetPlatoon: 'All Cadets', status: 'ACTIVE', date: new Date(),
      activeOperatorId: outsider.id, operatorLeaseToken: secondLease, operatorLockedAt: new Date(),
      operatorLockExpiresAt: new Date(Date.now() + 5 * 60_000), expectedCount: 1,
    } });
    const createAdditionalSession = async (label: string) => {
      const id = `sface-route-${suffix}-${label}`;
      const leaseToken = `sface-route-lease-${suffix}-${label}`;
      testSessionIds.push(id);
      return prisma.trainingSession.create({ data: {
        id, title: `Synthetic ${label} session`, activity: 'Synthetic only', timing: 'test',
        location: 'Disposable loopback database', focus: 'Synthetic route integration', conductedBy: operator.fullName,
        creatorRole: 'SENIOR', targetPlatoon: 'All Cadets', status: 'ACTIVE', date: new Date(),
        activeOperatorId: operator.id, operatorLeaseToken: leaseToken,
        operatorLockedAt: new Date(), operatorLockExpiresAt: new Date(Date.now() + 5 * 60_000), expectedCount: 1,
      } }).then((row) => ({ row, id, leaseToken }));
    };

    const operatorAuth = await prisma.authSession.create({ data: { userId: operator.id, expiresAt: new Date(Date.now() + 5 * 60_000) } });
    const outsiderAuth = await prisma.authSession.create({ data: { userId: outsider.id, expiresAt: new Date(Date.now() + 5 * 60_000) } });
    const unassignedAuth = await prisma.authSession.create({ data: { userId: unassigned.id, expiresAt: new Date(Date.now() + 5 * 60_000) } });
    const cadetAuth = await prisma.authSession.create({ data: { userId: cadet.id, expiresAt: new Date(Date.now() + 5 * 60_000) } });
    operatorSessionIds.push(operatorAuth.id, outsiderAuth.id, unassignedAuth.id, cadetAuth.id);
    const operatorToken = jwt.sign({ userId: operator.id, sid: operatorAuth.id }, process.env.JWT_SECRET!, { algorithm: 'HS256', expiresIn: '4m' });
    const outsiderToken = jwt.sign({ userId: outsider.id, sid: outsiderAuth.id }, process.env.JWT_SECRET!, { algorithm: 'HS256', expiresIn: '4m' });
    const unassignedToken = jwt.sign({ userId: unassigned.id, sid: unassignedAuth.id }, process.env.JWT_SECRET!, { algorithm: 'HS256', expiresIn: '4m' });
    const cadetToken = jwt.sign({ userId: cadet.id, sid: cadetAuth.id }, process.env.JWT_SECRET!, { algorithm: 'HS256', expiresIn: '4m' });

    // Load the real router before any test-scoped overrides. This first proves
    // that the production-default provider/policy path fails closed.
    const express = require('express') as typeof import('express');
    const attendanceRoutes = (require('../routes/attendance.routes') as { default: import('express').Router }).default;
    const app = express();
    app.use(express.json());
    app.use('/api/attendance', attendanceRoutes);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const scan = async (
      token?: string,
      targetSession = session.id,
      leaseToken = `sface-route-lease-${suffix}`,
      extraFields: Record<string, string> = {},
    ): Promise<Response> => {
      const form = new FormData();
      form.set('leaseToken', leaseToken);
      for (const [key, value] of Object.entries(extraFields)) form.set(key, value);
      for (let index = 0; index < 3; index += 1) {
        form.append('frames', new Blob([JPEG], { type: 'image/jpeg' }), `synthetic-${index}.jpg`);
      }
      return fetch(`${base}/api/attendance/sessions/${targetSession}/identify-and-mark`, {
        method: 'POST',
        ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
        body: form,
        signal: AbortSignal.timeout(15_000),
      });
    };

    const unauthenticated = await scan();
    assert.equal(unauthenticated.status, 401);
    pass('actual Express route rejects an unauthenticated scan with 401');
    const closedResponse = await scan(operatorToken);
    assert.equal(closedResponse.status, 503);
    assert.equal((await closedResponse.json() as any).code, 'BIOMETRIC_PROVIDER_NOT_CLEARED');
    assert.equal(inferenceCalls, 0);
    pass('actual route returns 503 with unchanged provider/policy gates; no inference dependency was called');

    // Test-only dependency injection is applied after proving the ordinary
    // route returns 503 with production gates closed. The harness refuses
    // non-test, hosted, or non-loopback/non-disposable environments.
    const identifyRoute = attendanceRoutes.stack.find((layer: any) =>
      layer.route?.path === '/sessions/:sessionId/identify-and-mark' && layer.route.methods?.post);
    providerGateLayer = identifyRoute?.route?.stack?.find((layer: any) => layer.name === 'denyUnclearedBiometricProvider');
    assert.ok(providerGateLayer, 'actual authenticated route must contain its provider clearance gate');
    actualProviderGateHandler = providerGateLayer.handle;
    providerGateLayer.handle = (_req: any, _res: any, next: any) => next();
    setTestExport(runtimeModule, 'isLocalBiometricVolunteerRuntime', () => true);
    setTestExport(policyModule, 'BIOMETRIC_1_TO_N_POLICY_PUBLISHED', true);
    setTestExport(faceClient, 'isLocalBiometricVolunteerEnabled', () => true);
    setTestExport(faceClient, 'isBiometricInferenceRuntimeEnabled', () => true);
    setTestExport(faceClient, 'isLocalSFaceServiceReady', async () => true);
    setTestExport(faceClient, 'identifySFaceRosterFrames', async (entries: Array<{ cadetId: string; embedding: number[] }>, frames: Buffer[]) => {
      inferenceCalls += 1;
      if (failInference) throw Object.assign(new Error('synthetic timeout'), { name: 'TimeoutError' });
      assert.equal(entries.length, 1, 'each operator/session scope produces only its eligible synthetic cadet');
      assert.ok(entries.every((entry) => entry.embedding.length === 128));
      assert.equal(frames.length, 3, 'gallery and exactly three frames cross one atomic request boundary');
      assert.ok(frames.every((frame) => frame.equals(JPEG)), 'only synthetic JPEG fixtures reach mocked inference');
      if (!mutationApplied && mutationPlan) {
        mutationApplied = true;
        if (mutationPlan === 'consent-binding') {
          await prisma.biometricEnrollment.update({ where: { cadetId }, data: { consentGrantId: null } });
        } else if (mutationPlan === 'template-fingerprint') {
          await prisma.biometricEnrollment.update({ where: { cadetId }, data: { encryptedTemplate: `${encryptedTemplate}changed` } });
        } else if (mutationPlan === 'enrollment-revoked') {
          await prisma.biometricEnrollment.update({ where: { cadetId }, data: { status: 'REVOKED', revokedAt: new Date() } });
        }
      }
      const selectedPlan = plansByCadet.get(entries[0].cadetId) || framePlan;
      assert.equal(selectedPlan.length, 3, 'exactly three synthetic frame verdicts must be supplied');
      return { results: selectedPlan } as any;
    });

    const matches = (subjectId = cadet.id): Decision[] => [0, 1, 2].map(() => ({
      verdict: 'MATCH', pad_passed: true, matched_subject: subjectId,
      confidence: 0.98, margin: 0.2, quality_score: 0.91, liveness_score: 0.95,
    }));
    const successPlan = (subjectId = cadet.id): Decision[] => {
      const rows = matches(subjectId);
      rows[2] = { verdict: 'NO_MATCH', pad_passed: true, matched_subject: null,
        confidence: 0.1, margin: 0.01, quality_score: 0.9, liveness_score: 0.94 };
      return rows;
    };
    const spoofPlan = (): Decision[] => {
      const rows = successPlan();
      rows[2] = { verdict: 'SPOOF_SUSPECTED', pad_passed: false, matched_subject: null,
        confidence: null, margin: null, quality_score: null, liveness_score: 0.1 };
      return rows;
    };
    const noMatch = (): Decision => ({ verdict: 'NO_MATCH', pad_passed: true, matched_subject: null,
      confidence: 0.1, margin: 0.01, quality_score: 0.9, liveness_score: 0.94 });
    const assertNoAttendance = async (targetSession: string, expectedCount: number, response: Response, expectedStatus: number) => {
      assert.equal(response.status, expectedStatus);
      const body = await response.json() as any;
      assert.notEqual(body?.record?.cadet?.id, cadet.id, 'rejected response must not claim a cadet was marked present');
      assert.equal(await prisma.trainingAttendance.count({ where: { sessionId: targetSession } }), 0);
      const storedSession = await prisma.trainingSession.findUniqueOrThrow({ where: { id: targetSession } });
      assert.equal(storedSession.presentCount, expectedCount);
    };
    const setPlan = (rows: Decision[], mutation: FrameMutation = null) => {
      framePlan = rows;
      mutationPlan = mutation;
      mutationApplied = false;
    };

    setPlan(successPlan());
    const clientGateAttempt = await scan(operatorToken, session.id, `sface-route-lease-${suffix}`, {
      testClearance: 'true', authorizedCadetIds: cadetId,
    });
    assert.equal(clientGateAttempt.status, 400);
    assert.equal((await clientGateAttempt.json() as any).code, 'UNEXPECTED_SCAN_FIELDS');
    assert.equal(inferenceCalls, 0);
    assert.equal(await prisma.trainingAttendance.count({ where: { sessionId: session.id } }), 0);
    pass('browser-supplied clearance or authorized-roster fields are rejected; gate overrides are not request inputs');

    setPlan(successPlan());
    const successful = await scan(operatorToken);
    assert.equal(successful.status, 200);
    const successBody = await successful.json() as any;
    assert.equal(successBody.record.cadet.id, cadet.id);
    assert.equal(successBody.record.cadet.regimentalNumber, cadet.regimentalNumber);
    assert.equal(successBody.record.cadet.fullName, cadet.fullName);
    assert.equal(await prisma.trainingAttendance.count({ where: { sessionId, cadetId } }), 1);
    assert.equal((await prisma.trainingSession.findUniqueOrThrow({ where: { id: session.id } })).presentCount, 1);
    assert.equal(inferenceCalls, 1, 'the scan performs exactly one inference request');
    pass(`actual authenticated route/controller wrote one row and returned synthetic identity ${cadet.regimentalNumber}`);

    setPlan(spoofPlan());
    const spoofed = await scan(operatorToken);
    assert.equal(spoofed.status, 422);
    assert.equal((await spoofed.json() as any).code, 'SPOOF_SUSPECTED');
    assert.equal(await prisma.trainingAttendance.count({ where: { sessionId, cadetId } }), 1);
    assert.equal((await prisma.trainingSession.findUniqueOrThrow({ where: { id: session.id } })).presentCount, 1);
    pass('a spoof-suspected frame vetoes the route scan despite two matching frames and creates no additional attendance');

    const insufficient = await createAdditionalSession('insufficient-consensus');
    setPlan([matches()[0], noMatch(), noMatch()]);
    await assertNoAttendance(insufficient.id, 0,
      await scan(operatorToken, insufficient.id, insufficient.leaseToken), 422);
    pass('insufficient one-of-three consensus rejects without a row or counter increment');

    const ambiguous = await createAdditionalSession('ambiguous-consensus');
    const split = matches();
    split[1] = { ...split[1], matched_subject: `${cadet.id}-OTHER` };
    split[2] = noMatch();
    setPlan(split);
    await assertNoAttendance(ambiguous.id, 0,
      await scan(operatorToken, ambiguous.id, ambiguous.leaseToken), 422);
    pass('split identity evidence is ambiguous and rejects without a row or counter increment');

    const outOfScope = await createAdditionalSession('out-of-scope-subject');
    setPlan(matches().map((row) => ({ ...row, matched_subject: outsiderId })));
    await assertNoAttendance(outOfScope.id, 0,
      await scan(operatorToken, outOfScope.id, outOfScope.leaseToken), 403);
    pass('inference subject outside the eligible roster is rejected before canonical write');

    const malformed = await createAdditionalSession('malformed-response');
    setPlan([matches()[0], { verdict: 'MATCH', pad_passed: false, matched_subject: cadet.id,
      confidence: 0.98, margin: 0.2, quality_score: 0.9, liveness_score: 0.95 }, matches()[2]]);
    await assertNoAttendance(malformed.id, 0,
      await scan(operatorToken, malformed.id, malformed.leaseToken), 503);
    pass('malformed PAD/match evidence fails strict consensus validation without a write');

    const timeout = await createAdditionalSession('inference-timeout');
    failInference = true;
    await assertNoAttendance(timeout.id, 0,
      await scan(operatorToken, timeout.id, timeout.leaseToken), 503);
    failInference = false;
    pass('inference timeout fails closed without attendance');

    const expiredLease = await createAdditionalSession('expired-lease');
    await prisma.trainingSession.update({ where: { id: expiredLease.id }, data: { operatorLockExpiresAt: new Date(Date.now() - 1_000) } });
    const callsBeforeLease = inferenceCalls;
    await assertNoAttendance(expiredLease.id, 0,
      await scan(operatorToken, expiredLease.id, expiredLease.leaseToken), 409);
    assert.equal(inferenceCalls, callsBeforeLease, 'expired lease must reject before inference');
    pass('expired operator lease rejects before inference and writes nothing');

    const callsBeforeRole = inferenceCalls;
    const unauthorizedRoleSession = await createAdditionalSession('unauthorized-role');
    await assertNoAttendance(unauthorizedRoleSession.id, 0,
      await scan(cadetToken, unauthorizedRoleSession.id, unauthorizedRoleSession.leaseToken), 403);
    assert.equal(inferenceCalls, callsBeforeRole, 'non-operator role must reject before inference');
    pass('authenticated cadet role cannot initiate attendance identification');

    setPlan(successPlan());
    const duplicate = await scan(operatorToken);
    assert.equal(duplicate.status, 409);
    assert.equal((await duplicate.json() as any).code, 'ALREADY_MARKED');
    assert.equal(await prisma.trainingAttendance.count({ where: { sessionId, cadetId } }), 1);
    assert.equal((await prisma.trainingSession.findUniqueOrThrow({ where: { id: session.id } })).presentCount, 1);
    pass('duplicate route scan is rejected without another attendance row or counter increment');

    setPlan(successPlan());
    const wrongSession = await scan(operatorToken, `sface-route-${suffix}-missing-session`);
    assert.equal(wrongSession.status, 404);
    assert.equal((await wrongSession.json() as any).code, 'SESSION_NOT_FOUND');
    setPlan(successPlan());
    const callsBeforeWrongLeaseOwner = inferenceCalls;
    const wrongOperator = await scan(unassignedToken);
    assert.equal(wrongOperator.status, 404);
    assert.equal((await wrongOperator.json() as any).code, 'SESSION_NOT_FOUND');
    assert.equal(inferenceCalls, callsBeforeWrongLeaseOwner);
    assert.equal(await prisma.trainingAttendance.count({ where: { sessionId } }), 1);
    pass('wrong session and authenticated but unassigned operator are rejected before face-service calls');

    const consentBindingSession = await createAdditionalSession('consent-binding');
    setPlan(successPlan(), 'consent-binding');
    const changedConsent = await scan(operatorToken, consentBindingSession.id, consentBindingSession.leaseToken);
    assert.equal(changedConsent.status, 409);
    assert.equal((await changedConsent.json() as any).code, 'BIOMETRIC_CONSENT_OR_ENROLLMENT_REVOKED');
    assert.equal(mutationApplied, true);
    assert.equal(await prisma.trainingAttendance.count({ where: { sessionId: consentBindingSession.id } }), 0);
    await prisma.biometricEnrollment.update({ where: { cadetId }, data: { consentGrantId: consent.id, encryptedTemplate } });
    pass('consent binding changed during mocked inference is rejected at the canonical write boundary');

    const templateBindingSession = await createAdditionalSession('template-binding');
    setPlan(successPlan(), 'template-fingerprint');
    const changedTemplate = await scan(operatorToken, templateBindingSession.id, templateBindingSession.leaseToken);
    assert.equal(changedTemplate.status, 409);
    assert.equal((await changedTemplate.json() as any).code, 'BIOMETRIC_CONSENT_OR_ENROLLMENT_REVOKED');
    assert.equal(mutationApplied, true);
    assert.equal(await prisma.trainingAttendance.count({ where: { sessionId: templateBindingSession.id } }), 0);
    pass('encrypted-template fingerprint changed during mocked inference is rejected at the canonical write boundary');

    await prisma.biometricEnrollment.update({ where: { cadetId }, data: { status: 'ENROLLED', revokedAt: null, consentGrantId: consent.id, encryptedTemplate } });
    const revokedEnrollmentSession = await createAdditionalSession('revoked-enrollment');
    setPlan(successPlan(), 'enrollment-revoked');
    const revokedEnrollment = await scan(operatorToken, revokedEnrollmentSession.id, revokedEnrollmentSession.leaseToken);
    assert.equal(revokedEnrollment.status, 409);
    assert.equal((await revokedEnrollment.json() as any).code, 'BIOMETRIC_CONSENT_OR_ENROLLMENT_REVOKED');
    assert.equal(await prisma.trainingAttendance.count({ where: { sessionId: revokedEnrollmentSession.id } }), 0);
    assert.equal((await prisma.trainingSession.findUniqueOrThrow({ where: { id: revokedEnrollmentSession.id } })).presentCount, 0);
    pass('enrollment revoked during mocked inference is rejected transactionally');

    await prisma.biometricEnrollment.update({ where: { cadetId }, data: { status: 'ENROLLED', revokedAt: null, consentGrantId: consent.id, encryptedTemplate } });
    const isolationSessionA = await createAdditionalSession('isolation-session-a');
    // The second operator's session is authorized for a different synthetic
    // cadet and carries its own independent lease.
    plansByCadet.set(cadet.id, matches(cadetTwo.id));
    plansByCadet.set(cadetTwo.id, matches(cadet.id));
    const wrongRosterA = await scan(operatorToken, isolationSessionA.id, isolationSessionA.leaseToken);
    const wrongRosterB = await scan(outsiderToken, secondSessionId, secondLease);
    await assertNoAttendance(isolationSessionA.id, 0, wrongRosterA, 403);
    await assertNoAttendance(secondSessionId, 0, wrongRosterB, 403);
    pass('cross-session synthetic identities are rejected against each operator-derived roster');

    plansByCadet.set(cadet.id, successPlan(cadet.id));
    plansByCadet.set(cadetTwo.id, successPlan(cadetTwo.id));
    const [isolatedA, isolatedB] = await Promise.all([
      scan(operatorToken, isolationSessionA.id, isolationSessionA.leaseToken),
      scan(outsiderToken, secondSessionId, secondLease),
    ]);
    assert.deepEqual([isolatedA.status, isolatedB.status], [200, 200]);
    assert.equal(await prisma.trainingAttendance.count({ where: { sessionId: isolationSessionA.id, cadetId: cadet.id } }), 1);
    assert.equal(await prisma.trainingAttendance.count({ where: { sessionId: isolationSessionA.id, cadetId: cadetTwo.id } }), 0);
    assert.equal(await prisma.trainingAttendance.count({ where: { sessionId: secondSessionId, cadetId: cadetTwo.id } }), 1);
    assert.equal(await prisma.trainingAttendance.count({ where: { sessionId: secondSessionId, cadetId: cadet.id } }), 0);
    assert.equal((await prisma.trainingSession.findUniqueOrThrow({ where: { id: isolationSessionA.id } })).presentCount, 1);
    assert.equal((await prisma.trainingSession.findUniqueOrThrow({ where: { id: secondSessionId } })).presentCount, 1);
    pass('concurrent distinct-operator/session scans persisted exactly their own eligible cadet rows and counters');

    const concurrentDuplicate = await createAdditionalSession('same-cadet-concurrent');
    const [sameScanOne, sameScanTwo] = await Promise.all([
      scan(operatorToken, concurrentDuplicate.id, concurrentDuplicate.leaseToken),
      scan(operatorToken, concurrentDuplicate.id, concurrentDuplicate.leaseToken),
    ]);
    assert.deepEqual([sameScanOne.status, sameScanTwo.status].sort(), [200, 409]);
    assert.equal(await prisma.trainingAttendance.count({ where: { sessionId: concurrentDuplicate.id, cadetId } }), 1);
    assert.equal((await prisma.trainingSession.findUniqueOrThrow({ where: { id: concurrentDuplicate.id } })).presentCount, 1);
    pass('concurrent duplicate scans produced one attendance row and one session-counter increment');
  } finally {
    if (actualPolicyPublished) Object.defineProperty(policyModule, 'BIOMETRIC_1_TO_N_POLICY_PUBLISHED', actualPolicyPublished);
    if (actualRuntimeCheck) Object.defineProperty(runtimeModule, 'isLocalBiometricVolunteerRuntime', actualRuntimeCheck);
    for (const [name, descriptor] of Object.entries(actualFaceClient)) {
      if (descriptor) Object.defineProperty(faceClient, name, descriptor);
    }
    if (providerGateLayer && actualProviderGateHandler) providerGateLayer.handle = actualProviderGateHandler;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.$transaction(async (tx) => {
      await tx.authSession.deleteMany({ where: { id: { in: operatorSessionIds } } });
      await tx.trainingAttendance.deleteMany({ where: { sessionId: { in: testSessionIds } } });
      await tx.biometricVerificationAttempt.deleteMany({ where: { sessionId: { in: testSessionIds } } });
      await tx.attendanceNotification.deleteMany({ where: { sessionId: { in: testSessionIds } } });
      await tx.trainingSession.deleteMany({ where: { id: { in: testSessionIds } } });
      await tx.biometricTemplate.deleteMany({ where: { cadetId: { in: [cadetId, cadetTwoId] } } });
      await tx.biometricEnrollment.deleteMany({ where: { cadetId: { in: [cadetId, cadetTwoId] } } });
      await tx.biometricConsent.deleteMany({ where: { subjectCadetId: { in: [cadetId, cadetTwoId] } } });
      await tx.seniorAssignment.deleteMany({ where: { OR: [{ seniorId: operatorId, cadetId }, { seniorId: outsiderId, cadetId: cadetTwoId }] } });
      await tx.auditLog.deleteMany({ where: { OR: [{ actorId: { in: [operatorId, outsiderId, unassignedId, cadetId, cadetTwoId] } }, { targetId: { in: [operatorId, outsiderId, unassignedId, cadetId, cadetTwoId] } }] } });
      await tx.user.deleteMany({ where: { id: { in: [operatorId, outsiderId, unassignedId, cadetId, cadetTwoId] } } });
    });
    const residue = await Promise.all([
      prisma.user.count({ where: { id: { in: [operatorId, outsiderId, unassignedId, cadetId, cadetTwoId] } } }),
      prisma.trainingSession.count({ where: { id: { in: testSessionIds } } }),
      prisma.trainingAttendance.count({ where: { sessionId: { in: testSessionIds } } }),
      prisma.biometricEnrollment.count({ where: { cadetId: { in: [cadetId, cadetTwoId] } } }),
      prisma.biometricConsent.count({ where: { subjectCadetId: { in: [cadetId, cadetTwoId] } } }),
    ]);
    assert.ok(residue.every((count) => count === 0), 'test cleanup must remove synthetic rows');
    console.log('[CLEANUP] Route-test users, consent, enrollment, session, attendance, auth, audit, and notifications removed.');
    await prisma.$disconnect();
  }
}

void run().catch((error) => {
  console.error('Disposable PostgreSQL SFace route integration failed:', error);
  process.exitCode = 1;
});
