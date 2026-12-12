import './test-isolation-guard';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { Prisma } from '@prisma/client';
import { prisma } from '../db';
import { DISPOSABLE_DB_CONFIRMATION, validateDisposableTestDatabase } from '../databaseSafety';
import {
  BIOMETRIC_1_TO_N_POLICY_HASH,
  BIOMETRIC_1_TO_N_POLICY_PUBLISHED,
  BIOMETRIC_1_TO_N_POLICY_VERSION,
} from '../services/biometricConsentPolicy.service';
import {
  buildBiometricPayload,
  encryptBiometricPayload,
  loadBiometricKeyring,
  SFACE_DESCRIPTOR_FORMAT,
} from '../services/biometricCrypto.service';
import { loadSFaceRosterTemplates } from '../services/biometricSFaceRosterTemplates.service';
import { persistSFaceEnrollmentInTransaction } from '../services/biometricEnrollmentPersistence.service';
import {
  evaluateRosterIdentificationConsensus,
} from '../services/biometricRosterIdentification.service';
import {
  SFACE_MODEL_NAME,
  SFACE_MODEL_VERSION,
  SFACE_PROVIDER_ID,
  encryptedTemplateFingerprint,
} from '../services/sfaceRecognition.service';
import { getEligibleCadetsForMuster, recordVerifiedBiometricAttendance } from '../controllers/attendance.controller';

const vector = (axis = 0): number[] => Array.from({ length: 128 }, (_, index) => index === axis ? 1 : 0);
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const response = () => ({
  statusCode: 200,
  body: undefined as any,
  status(code: number) { this.statusCode = code; return this; },
  json(body: unknown) { this.body = body; return this; },
});

function assertDisposableDatabase(): string {
  const url = process.env.DISPOSABLE_TEST_DATABASE_URL || '';
  validateDisposableTestDatabase(url);
  const target = new URL(url);
  assert.equal(target.hostname, '127.0.0.1');
  assert.match(target.pathname.slice(1), /^ncc_biometric_test_[a-z0-9_]+$/);
  assert.equal(process.env.ALLOW_DISPOSABLE_TEST_DB, 'true');
  assert.equal(process.env.NCC_DISPOSABLE_DB_CONFIRMATION, DISPOSABLE_DB_CONFIRMATION);
  assert.equal(process.env.DATABASE_URL, url);
  assert.equal(process.env.DIRECT_URL, url);
  return url;
}

async function run(): Promise<void> {
  const databaseUrl = assertDisposableDatabase();
  assert.equal(BIOMETRIC_1_TO_N_POLICY_PUBLISHED, false, 'published policy gate must remain closed');
  assert.notEqual(process.env.BIOMETRICS_ENABLED, 'true');
  assert.notEqual(process.env.FACE_MODEL_ARTIFACTS_CLEARED, 'true');
  assert.notEqual(process.env.PAD_MODEL_ARTIFACTS_CLEARED, 'true');

  // This test exercises persistence and roster services with synthetic data.
  // No face model, PAD implementation or camera is initialized.
  process.env.ATTENDANCE_NOTIF_MODE = 'TEST';
  process.env.JWT_SECRET = randomBytes(48).toString('hex');
  const keyring = { activeKeyId: 'sface-it-key', keys: { 'sface-it-key': Buffer.alloc(32, 73) } };
  const dbIdentity = await prisma.$queryRaw<Array<{ database: string; serverVersion: string }>>(Prisma.sql`
    SELECT current_database() AS database, current_setting('server_version') AS "serverVersion"
  `);
  assert.equal(dbIdentity[0]?.database, new URL(databaseUrl).pathname.slice(1));
  console.log(`[DB] loopback=127.0.0.1 database=${dbIdentity[0].database} PostgreSQL=${dbIdentity[0].serverVersion}`);

  const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
  const operatorId = `sface-it-${suffix}-senior`;
  const cadetId = `sface-it-${suffix}-cadet`;
  const outsideCadetId = `sface-it-${suffix}-outside`;
  const sessionId = `sface-it-${suffix}-session`;
  const authSessionIds: string[] = [];
  let server: ReturnType<import('express').Express['listen']> | undefined;

  try {
    const [operator, cadet] = await Promise.all([
      prisma.user.create({ data: {
        id: operatorId, fullName: 'Synthetic SFace Operator', regimentalNumber: `SFACE-${suffix}-OP`,
        collegeRollNumber: `SFACE-ROLL-${suffix}-OP`, email: `sface-op-${suffix}@example.invalid`,
        year: 'Synthetic', branch: 'Synthetic', platoonName: 'Alpha', passwordHash: 'synthetic-only',
        role: 'SENIOR', status: 'ACTIVE', emailVerified: true,
      } }),
      prisma.user.create({ data: {
        id: cadetId, fullName: 'Synthetic SFace Cadet', regimentalNumber: `SFACE-${suffix}-CADET`,
        collegeRollNumber: `SFACE-ROLL-${suffix}-CADET`, email: `sface-cadet-${suffix}@example.invalid`,
        year: 'Synthetic', branch: 'Synthetic', platoonName: 'Alpha', passwordHash: 'synthetic-only',
        role: 'CADET', status: 'ACTIVE', emailVerified: true,
      } }),
      prisma.user.create({ data: {
        id: outsideCadetId, fullName: 'Synthetic Out of Scope Cadet', regimentalNumber: `SFACE-${suffix}-OUT`,
        collegeRollNumber: `SFACE-ROLL-${suffix}-OUT`, email: `sface-out-${suffix}@example.invalid`,
        year: 'Synthetic', branch: 'Synthetic', platoonName: 'Bravo', passwordHash: 'synthetic-only',
        role: 'CADET', status: 'ACTIVE', emailVerified: true,
      } }),
    ]);
    await prisma.seniorAssignment.create({ data: { seniorId: operator.id, cadetId: cadet.id } });

    const consent = await prisma.biometricConsent.create({ data: {
      id: `sface-it-${suffix}-consent`, subjectCadetId: cadet.id, purpose: 'ATTENDANCE_1_TO_N',
      providerType: 'SUBJECT', policyVersion: BIOMETRIC_1_TO_N_POLICY_VERSION,
      policyTextHash: BIOMETRIC_1_TO_N_POLICY_HASH, consentedAt: new Date(Date.now() - 1_000),
    } });
    const payload = buildBiometricPayload(vector(), cadet.id, { id: cadet.id, role: 'CADET' }, {
      modelName: SFACE_MODEL_NAME,
      modelVersion: SFACE_MODEL_VERSION,
      consentPolicyVersion: BIOMETRIC_1_TO_N_POLICY_VERSION,
    }, SFACE_DESCRIPTOR_FORMAT, 'ATTENDANCE_1_TO_N');
    payload.captureStatus = 'SERVER_VERIFIED';
    payload.consent = {
      purpose: 'ATTENDANCE_1_TO_N',
      policyVersion: consent.policyVersion,
      consentedAt: consent.consentedAt.toISOString(),
      subjectId: cadet.id,
      recordedById: cadet.id,
      recordedByRole: 'CADET',
    };
    const encryptedTemplate = encryptBiometricPayload(payload, cadet.id, keyring);
    await prisma.$transaction((tx) => persistSFaceEnrollmentInTransaction(tx, {
      cadetId: cadet.id,
      consentGrantId: consent.id,
      actor: { id: cadet.id, role: 'CADET', fullName: cadet.fullName },
      encryptedTemplate,
      qualityScore: 0.91,
      enrolledAt: new Date(),
      auditAction: 'BIOMETRIC_FACE_ENROLLED_BY_SUBJECT',
    }), { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

    const persisted = await prisma.biometricEnrollment.findUniqueOrThrow({ where: { cadetId: cadet.id } });
    assert.equal(persisted.providerId, SFACE_PROVIDER_ID);
    assert.equal(persisted.consentGrantId, consent.id);
    assert.equal(persisted.encryptedTemplate, encryptedTemplate);
    console.log('[PASS] Synthetic encrypted enrollment persisted with the exact SFace provider and consent binding.');

    await prisma.trainingSession.create({ data: {
      id: sessionId, title: 'Synthetic SFace integration session', activity: 'Synthetic test', timing: 'test',
      location: 'Disposable local database', focus: 'Synthetic only', conductedBy: operator.fullName,
      creatorRole: 'SENIOR', targetPlatoon: 'All Cadets', status: 'ACTIVE', date: new Date(),
      activeOperatorId: operator.id, operatorLeaseToken: `sface-it-lease-${suffix}`,
      operatorLockedAt: new Date(), operatorLockExpiresAt: new Date(Date.now() + 60_000), expectedCount: 1,
    } });

    const eligible = await getEligibleCadetsForMuster('SENIOR', operator.id, 'All Cadets', new Date(), prisma);
    assert.deepEqual(eligible.map((row) => row.id), [cadet.id], 'server-derived Senior scope must exclude the unassigned synthetic cadet');
    const roster = await loadSFaceRosterTemplates(prisma, eligible.map((row) => row.id), keyring);
    assert.equal(roster.candidateEnrollmentCount, 1);
    assert.deepEqual(roster.templates.map((row) => row.cadetId), [cadet.id]);
    assert.equal(roster.bindingByCadet.get(cadet.id)?.descriptorFormat, SFACE_DESCRIPTOR_FORMAT);
    assert.equal(roster.bindingByCadet.get(cadet.id)?.providerId, SFACE_PROVIDER_ID);
    assert.equal(roster.templates[0].descriptor.length, 128);
    console.log('[PASS] Server-derived eligible roster retrieved only the assigned active SFace enrollment; template decrypted and metadata validated.');

    const spoof = evaluateRosterIdentificationConsensus([
      { verdict: 'MATCH', pad_passed: true, matched_subject: cadet.id, confidence: 0.99, margin: 0.2, quality_score: 0.9, liveness_score: 0.9 },
      { verdict: 'MATCH', pad_passed: true, matched_subject: cadet.id, confidence: 0.98, margin: 0.2, quality_score: 0.9, liveness_score: 0.9 },
      { verdict: 'SPOOF_SUSPECTED', pad_passed: false, matched_subject: null, confidence: null, margin: null, quality_score: null, liveness_score: 0.1 },
    ]);
    assert.deepEqual(spoof, { accepted: false, votes: 0, confidence: null, reason: 'SPOOF_VETO' });
    assert.equal(await prisma.trainingAttendance.count({ where: { sessionId } }), 0);
    console.log('[PASS] Mocked PAD spoof veto rejected the scan before the attendance writer; no row was created.');

    const consensus = evaluateRosterIdentificationConsensus([
      { verdict: 'MATCH', pad_passed: true, matched_subject: cadet.id, confidence: 0.99, margin: 0.2, quality_score: 0.9, liveness_score: 0.9 },
      { verdict: 'MATCH', pad_passed: true, matched_subject: cadet.id, confidence: 0.98, margin: 0.2, quality_score: 0.9, liveness_score: 0.9 },
      { verdict: 'NO_MATCH', pad_passed: true, matched_subject: null, confidence: 0.1, margin: 0.01, quality_score: 0.9, liveness_score: 0.9 },
    ]);
    assert.equal(consensus.accepted, true);
    if (!consensus.accepted) throw new Error('synthetic mocked consensus should be accepted');
    const binding = roster.bindingByCadet.get(cadet.id)!;
    const proof = {
      cadetId: cadet.id,
      confidenceScore: consensus.confidence,
      providerId: SFACE_PROVIDER_ID,
      livenessOutcome: 'SYNTHETIC_MOCK_PAD_PASSED_2_OF_3',
      leaseToken: `sface-it-lease-${suffix}`,
      requiredCadetStatus: 'ACTIVE',
      verificationBinding: {
        cadetId: cadet.id,
        enrollmentId: binding.enrollmentId,
        consentGrantId: binding.consentGrantId,
        encryptedTemplateSha256: encryptedTemplateFingerprint(encryptedTemplate),
        purpose: 'ATTENDANCE_1_TO_N' as const,
        providerId: binding.providerId,
        modelName: binding.modelName,
        modelVersion: binding.modelVersion,
        descriptorFormat: binding.descriptorFormat,
        policyVersion: binding.policyVersion,
        policyTextHash: binding.policyTextHash,
      },
    };
    const writeResponse = response();
    const request: any = {
      params: { sessionId }, body: {},
      user: { id: operator.id, fullName: operator.fullName, role: 'SENIOR', status: 'ACTIVE' },
    };
    await recordVerifiedBiometricAttendance(request, writeResponse as any, proof as any);
    assert.equal(writeResponse.statusCode, 200);
    assert.equal(writeResponse.body.record.cadet.id, cadet.id);
    assert.equal(writeResponse.body.record.cadet.regimentalNumber, cadet.regimentalNumber);
    const attendance = await prisma.trainingAttendance.findUniqueOrThrow({ where: { sessionId_cadetId: { sessionId, cadetId } } });
    assert.equal(attendance.verificationMethod, 'BIOMETRIC_PROVIDER');
    assert.equal(attendance.verificationStatus, 'VERIFIED');
    assert.equal(await prisma.biometricVerificationAttempt.count({ where: { sessionId, matchedCadetId: cadet.id } }), 1);
    assert.equal((await prisma.trainingSession.findUniqueOrThrow({ where: { id: sessionId } })).presentCount, 1);
    console.log(`[PASS] Mocked 2-of-3 SFace decision persisted via canonical writer for ${cadet.regimentalNumber}; session counter incremented once.`);

    const duplicate = response();
    await recordVerifiedBiometricAttendance(request, duplicate as any, proof as any);
    assert.equal(duplicate.statusCode, 409);
    assert.equal(duplicate.body.code, 'ALREADY_MARKED');
    assert.equal(await prisma.trainingAttendance.count({ where: { sessionId, cadetId } }), 1);
    assert.equal((await prisma.trainingSession.findUniqueOrThrow({ where: { id: sessionId } })).presentCount, 1);
    console.log('[PASS] Duplicate SFace attendance write was rejected; no second row or counter increment.');

    // Exercise the real Express route with the real auth and clearance middleware.
    // The policy/provider remain closed, so no request can reach SFace inference.
    const auth = await prisma.authSession.create({ data: {
      userId: operator.id,
      expiresAt: new Date(Date.now() + 60_000),
    } });
    authSessionIds.push(auth.id);
    const token = jwt.sign({ userId: operator.id, sid: auth.id }, process.env.JWT_SECRET!, { algorithm: 'HS256', expiresIn: '45s' });
    const express = require('express') as typeof import('express');
    const attendanceRoutes = (require('../routes/attendance.routes') as { default: import('express').Router }).default;
    const app = express();
    app.use(express.json());
    app.use('/api/attendance', attendanceRoutes);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server!.once('listening', resolve));
    const port = (server.address() as { port: number }).port;
    const unauthorized = await fetch(`http://127.0.0.1:${port}/api/attendance/sessions/${sessionId}/identify-and-mark`, { method: 'POST' });
    assert.equal(unauthorized.status, 401);
    const gated = await fetch(`http://127.0.0.1:${port}/api/attendance/sessions/${sessionId}/identify-and-mark`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}',
    });
    const gatedBody = await gated.json() as { code?: string };
    assert.equal(gated.status, 503);
    assert.equal(gatedBody.code, 'BIOMETRIC_PROVIDER_NOT_CLEARED');
    assert.equal(await prisma.trainingAttendance.count({ where: { sessionId } }), 1);
    console.log('[PASS] Actual authenticated Express 1:N route returned 401 without auth and 503 for an authorized operator under closed provider/policy gates; inference was not invoked.');
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await prisma.$transaction(async (tx) => {
      await tx.authSession.deleteMany({ where: { id: { in: authSessionIds } } });
      await tx.trainingAttendance.deleteMany({ where: { sessionId } });
      await tx.biometricVerificationAttempt.deleteMany({ where: { sessionId } });
      await tx.attendanceNotification.deleteMany({ where: { sessionId } });
      await tx.trainingSession.deleteMany({ where: { id: sessionId } });
      await tx.biometricTemplate.deleteMany({ where: { cadetId: { in: [cadetId, outsideCadetId] } } });
      await tx.biometricEnrollment.deleteMany({ where: { cadetId: { in: [cadetId, outsideCadetId] } } });
      await tx.biometricConsent.deleteMany({ where: { subjectCadetId: { in: [cadetId, outsideCadetId] } } });
      await tx.seniorAssignment.deleteMany({ where: { seniorId: operatorId, cadetId } });
      await tx.auditLog.deleteMany({ where: { OR: [{ actorId: { in: [operatorId, cadetId] } }, { targetId: { in: [operatorId, cadetId] } }] } });
      await tx.user.deleteMany({ where: { id: { in: [operatorId, cadetId, outsideCadetId] } } });
    });
    const leftovers = await Promise.all([
      prisma.user.count({ where: { id: { in: [operatorId, cadetId, outsideCadetId] } } }),
      prisma.trainingSession.count({ where: { id: sessionId } }),
      prisma.trainingAttendance.count({ where: { sessionId } }),
      prisma.biometricEnrollment.count({ where: { cadetId } }),
      prisma.biometricConsent.count({ where: { subjectCadetId: cadetId } }),
    ]);
    assert.ok(leftovers.every((count) => count === 0), 'all synthetic records must be removed');
    console.log('[CLEANUP] All SFace synthetic users, consent, enrollment, session, attendance, auth, audit, and notifications removed.');
    await prisma.$disconnect();
  }
}

void run().catch((error) => {
  console.error('Disposable PostgreSQL SFace integration failed:', error);
  process.exitCode = 1;
});
