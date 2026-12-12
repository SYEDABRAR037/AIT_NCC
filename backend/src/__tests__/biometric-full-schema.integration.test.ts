import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';

type Target = { host: string; port: number; database: string };
const DB_PREFIX = 'ncc_full_schema_test_';
const CADet = 'SYNTHETIC-FULL-CAD1';
const OUTSIDER = 'SYNTHETIC-FULL-CAD2';
const SENIOR = 'SYNTHETIC-FULL-SENIOR';
const UNAUTHORIZED = 'SYNTHETIC-FULL-UNAUTHORIZED';
const LEASE = 'SYNTHETIC-FULL-LEASE';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const DESCRIPTOR = [1, ...new Array(127).fill(0)];
const TEST_POLICY_VERSION = '2026.12.v1';
type InferenceGate = {
  expected: number;
  arrived: number;
  started: ReturnType<typeof deferred<void>>;
  release: ReturnType<typeof deferred<void>>;
};

function parseTarget(raw: string | undefined, name: string): Target {
  assert.ok(raw, `${name} is required`);
  const url = new URL(raw!);
  assert.ok(['postgres:', 'postgresql:'].includes(url.protocol));
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  assert.ok(['127.0.0.1', '::1', 'localhost'].includes(host), `${name} must be loopback`);
  const port = Number(url.port || 5432);
  const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
  assert.match(database, /^ncc_full_schema_test_[a-f0-9]{8}$/);
  return { host, port, database };
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(label: string, predicate: () => Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await predicate()) return;
    await wait(10);
  }
  throw new Error(`TEST_BARRIER_TIMEOUT:${label}`);
}

async function run(): Promise<void> {
  assert.equal(process.env.NODE_ENV, 'test', 'run only in test mode');
  assert.equal(process.env.PURE_MOCK_TEST, undefined, 'real disposable database test cannot use pure mock mode');
  const target = parseTarget(process.env.DATABASE_URL, 'DATABASE_URL');
  const directTarget = parseTarget(process.env.DIRECT_URL, 'DIRECT_URL');
  assert.deepEqual(target, directTarget, 'DATABASE_URL and DIRECT_URL must identify the same loopback database');
  assert.equal(process.env.DISPOSABLE_TEST_DATABASE_URL, process.env.DATABASE_URL);
  assert.equal(process.env.ALLOW_DISPOSABLE_TEST_DB, 'true');
  assert.equal(process.env.NCC_DISPOSABLE_DB_CONFIRMATION, 'I_CONFIRMED_THIS_IS_AN_EMPTY_DISPOSABLE_TEST_DATABASE');
  for (const marker of [
    'RENDER', 'RENDER_SERVICE_ID', 'VERCEL', 'VERCEL_ENV', 'NETLIFY', 'CONTEXT',
    'AWS_EXECUTION_ENV', 'AWS_LAMBDA_FUNCTION_NAME', 'K_SERVICE', 'GAE_ENV', 'DYNO',
    'WEBSITE_INSTANCE_ID', 'FLY_APP_NAME', 'RAILWAY_ENVIRONMENT',
  ]) assert.equal(process.env[marker], undefined, `hosted runtime marker ${marker} forbids this test`);

  // Import the real application Prisma singleton only after the disposable target guard.
  const { prisma } = require('../db') as typeof import('../db');
  const { PrismaClient, Prisma } = require('@prisma/client') as typeof import('@prisma/client');
  const observer = new PrismaClient({ datasourceUrl: process.env.DIRECT_URL });
  const operator = new PrismaClient({ datasourceUrl: process.env.DIRECT_URL });
  const cadet = new PrismaClient({ datasourceUrl: process.env.DIRECT_URL });

  // The DB client is now pinned by databaseSafety.ts. Local opt-in is scoped to
  // this disposable process so the real route's provider gate can execute.
  process.env.NODE_ENV = 'development';
  process.env.BIOMETRICS_ENABLED = 'true';
  process.env.BIOMETRIC_LOCAL_VOLUNTEER_MODE = 'true';
  process.env.FACE_SERVICE_URL = 'http://127.0.0.1:8765';
  process.env.FACE_SERVICE_SECRET = randomBytes(32).toString('hex');
  process.env.JWT_SECRET = randomBytes(48).toString('hex');
  process.env.BIOMETRIC_ENCRYPTION_KEYS = JSON.stringify({ test_key: randomBytes(32).toString('base64') });
  process.env.BIOMETRIC_ENCRYPTION_ACTIVE_KEY_ID = 'test_key';
  process.env.BIOMETRIC_MODEL_NAME = 'synthetic-sface-test';
  process.env.BIOMETRIC_MODEL_VERSION = 'synthetic-test-only';
  process.env.BIOMETRIC_CONSENT_POLICY_VERSION = TEST_POLICY_VERSION;
  process.env.ATTENDANCE_NOTIF_MODE = 'TEST';

  const { encryptBiometricPayload, buildBiometricPayload, SFACE_DESCRIPTOR_FORMAT } = require('../services/biometricCrypto.service') as typeof import('../services/biometricCrypto.service');
  const { BIOMETRIC_CONSENT_POLICY_HASH, BIOMETRIC_CONSENT_POLICY_VERSION } = require('../controllers/biometricConsent.controller') as typeof import('../controllers/biometricConsent.controller');
  const express = require('express') as typeof import('express');
  const attendanceRoutes = (require('../routes/attendance.routes') as { default: import('express').Router }).default;
  const biometricRoutes = (require('../routes/biometric.routes') as { default: import('express').Router }).default;

  const identity = await observer.$queryRaw<Array<{ database: string; host: string; port: number; version: string }>>`
    SELECT current_database() AS database, inet_server_addr()::text AS host,
      inet_server_port() AS port, current_setting('server_version') AS version
  `;
  assert.equal(identity[0].database, target.database);
  const prior = await observer.$queryRaw<Array<{ userTable: string | null }>>`SELECT to_regclass('public."User"')::text AS "userTable"`;
  assert.notEqual(prior[0]?.userTable, null, 'existing Prisma migrations must have prepared the application schema');
  console.log(`FULL_SCHEMA_POSTGRES=${identity[0].version}; CLIENT_LOOPBACK=${target.host}:${target.port}; SERVER=${identity[0].host}:${identity[0].port}; DB=${identity[0].database}`);

  const hash = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
  let appPort = 0;
  let responsePlan: unknown = matchedFrames();
  let gate: InferenceGate | null = null;
  const nativeFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = String(input);
    if (url === 'http://127.0.0.1:8765/health') return new Response('{}', { status: 503 });
    if (url === 'http://127.0.0.1:8765/verify-1-to-1') {
      const payload = JSON.parse(String(init?.body || '{}')) as { template?: number[]; frames?: string[] };
      assert.equal(payload.template?.length, 128, 'actual local client must decrypt and send one 128D template');
      assert.deepEqual(payload.template, DESCRIPTOR);
      assert.equal(payload.frames?.length, 3, 'actual local client must send exactly three frames');
      assert.ok(payload.frames?.every((frame) => Buffer.from(frame, 'base64').equals(JPEG)));
      if (gate) {
        gate.arrived += 1;
        if (gate.arrived >= gate.expected) gate.started.resolve(undefined);
        await gate.release.promise;
      }
      return new Response(JSON.stringify(responsePlan), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url === 'http://127.0.0.1:8765/enroll/analyze') {
      return new Response(JSON.stringify({ verdict: 'MATCH', embedding: DESCRIPTOR, quality_score: 0.95 }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    }
    if (url.startsWith(`http://127.0.0.1:${appPort}/`)) return nativeFetch(input, init);
    throw new Error('INTEGRATION_TEST_BLOCKED_UNEXPECTED_NETWORK');
  }) as typeof fetch;

  function matchedFrames(): unknown {
    return { results: [0, 1, 2].map(() => ({ verdict: 'MATCH', pad_passed: true, confidence: 0.95, liveness_score: 0.99, quality_score: 0.96 })) };
  }
  function spoofFrames(): unknown {
    const rows = matchedFrames() as { results: Array<Record<string, unknown>> };
    rows.results[2] = { verdict: 'SPOOF_SUSPECTED', pad_passed: false, confidence: null, liveness_score: 0.1, quality_score: null };
    return rows;
  }
  function weakFrames(): unknown {
    const rows = matchedFrames() as { results: Array<Record<string, unknown>> };
    rows.results[1] = { verdict: 'NO_MATCH', pad_passed: true, confidence: 0.1, liveness_score: 0.99, quality_score: 0.96 };
    rows.results[2] = { verdict: 'NO_MATCH', pad_passed: true, confidence: 0.1, liveness_score: 0.99, quality_score: 0.96 };
    return rows;
  }
  function pauseInference(expected: number) {
    const next = { expected, arrived: 0, started: deferred<void>(), release: deferred<void>() };
    gate = next;
    return {
      started: next.started.promise,
      release: () => { next.release.resolve(); if (gate === next) gate = null; },
    };
  }

  const app = express();
  app.use(express.json());
  app.use('/api/attendance', attendanceRoutes);
  app.use('/api/biometric', biometricRoutes);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  appPort = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${appPort}`;

  async function createUser(id: string, role: 'SENIOR' | 'CADET') {
    return prisma.user.create({ data: {
      id, fullName: `Synthetic ${id}`, regimentalNumber: `TEST-${id}`, collegeRollNumber: `ROLL-${id}`,
      email: `${id.toLowerCase()}@ncc.local.test`, year: 'FE', branch: 'TEST', platoonName: 'Alpha',
      passwordHash: 'synthetic-not-used', role, status: 'ACTIVE', emailVerified: true,
    } });
  }

  async function createAuth(userId: string) {
    const row = await prisma.authSession.create({ data: { userId, expiresAt: new Date(Date.now() + 60 * 60_000) } });
    return jwt.sign({ userId, sid: row.id }, process.env.JWT_SECRET!, { algorithm: 'HS256', expiresIn: '45m' });
  }

  const tokens = new Map<string, string>();
  async function authFetch(path: string, token: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    headers.set('authorization', `Bearer ${token}`);
    return nativeFetch(`${base}${path}`, { ...init, headers, signal: AbortSignal.timeout(20_000) });
  }
  function scanForm(sessionId: string, cadetId = CADet) {
    const form = new FormData();
    form.set('cadetId', cadetId);
    form.set('leaseToken', LEASE);
    for (let i = 0; i < 3; i++) form.append('frames', new Blob([JPEG], { type: 'image/jpeg' }), `synthetic-${i}.jpg`);
    return form;
  }
  async function scan(sessionId: string, token = tokens.get(SENIOR)!, cadetId = CADet) {
    return authFetch(`/api/attendance/sessions/${sessionId}/verify-1-to-1`, token, { method: 'POST', body: scanForm(sessionId, cadetId) });
  }
  async function createSession() {
    return prisma.trainingSession.create({ data: {
      title: 'Synthetic integration muster', activity: 'Synthetic integration test', timing: '0600-0730',
      startTime: '06:00', location: 'Local test only', focus: 'Synthetic test', conductedBy: SENIOR,
      creatorRole: 'SENIOR', targetPlatoon: 'All Cadets', status: 'ACTIVE', activeOperatorId: SENIOR,
      operatorLeaseToken: LEASE, operatorLockedAt: new Date(), operatorLockExpiresAt: new Date(Date.now() + 60_000),
      expectedCount: 1, presentCount: 0, absentCount: 0, date: new Date(),
    } });
  }
  async function newEncryptedTemplate(consentId: string) {
    const config = { modelName: process.env.BIOMETRIC_MODEL_NAME!, modelVersion: process.env.BIOMETRIC_MODEL_VERSION!, consentPolicyVersion: TEST_POLICY_VERSION };
    const payload = buildBiometricPayload(DESCRIPTOR, CADet, { id: SENIOR, role: 'SENIOR' }, config, SFACE_DESCRIPTOR_FORMAT);
    payload.captureStatus = 'SERVER_VERIFIED';
    const consent = await prisma.biometricConsent.findUniqueOrThrow({ where: { id: consentId } });
    payload.consent = { purpose: 'ATTENDANCE_1_TO_1', policyVersion: consent.policyVersion, consentedAt: consent.consentedAt.toISOString(), subjectId: CADet, recordedById: CADet, recordedByRole: 'CADET' };
    return encryptBiometricPayload(payload, CADet, require('../services/biometricCrypto.service').loadBiometricKeyring());
  }
  async function resetLifecycle() {
    await prisma.biometricEnrollment.deleteMany({ where: { cadetId: CADet } });
    await prisma.biometricTemplate.deleteMany({ where: { cadetId: CADet } });
    await prisma.biometricConsent.deleteMany({ where: { subjectCadetId: CADet } });
    const consent = await prisma.biometricConsent.create({ data: {
      subjectCadetId: CADet, purpose: 'ATTENDANCE_1_TO_1', providerType: 'SUBJECT',
      policyVersion: BIOMETRIC_CONSENT_POLICY_VERSION, policyTextHash: BIOMETRIC_CONSENT_POLICY_HASH,
    } });
    const encrypted = await newEncryptedTemplate(consent.id);
    await prisma.biometricEnrollment.create({ data: {
      cadetId: CADet, consentGrantId: consent.id, status: 'ENROLLED', encryptedTemplate: encrypted,
      providerId: 'synthetic-test-only', enrolledByUserId: SENIOR, enrolledAt: new Date(),
    } });
    await prisma.biometricTemplate.create({ data: {
      cadetId: CADet, descriptor: encrypted, registeredBy: 'TEST_ONLY',
    } });
    return { consent, encrypted };
  }
  async function attendanceRows(sessionId: string) {
    return prisma.trainingAttendance.findMany({ where: { sessionId, cadetId: CADet }, select: { id: true, status: true, verificationMethod: true } });
  }
  async function verificationAttempts(sessionId: string) {
    return prisma.biometricVerificationAttempt.count({ where: { sessionId } });
  }

  try {
    await prisma.user.createMany({ data: [
      { id: SENIOR, fullName: 'Synthetic Senior', regimentalNumber: `TEST-${SENIOR}`, collegeRollNumber: `ROLL-${SENIOR}`, email: 'senior.fullschema@ncc.local.test', year: 'NA', branch: 'TEST', platoonName: 'Alpha', passwordHash: 'synthetic-not-used', role: 'SENIOR', status: 'ACTIVE', emailVerified: true },
      { id: UNAUTHORIZED, fullName: 'Synthetic Unauthorized', regimentalNumber: `TEST-${UNAUTHORIZED}`, collegeRollNumber: `ROLL-${UNAUTHORIZED}`, email: 'unauthorized.fullschema@ncc.local.test', year: 'FE', branch: 'TEST', platoonName: 'Alpha', passwordHash: 'synthetic-not-used', role: 'CADET', status: 'ACTIVE', emailVerified: true },
      { id: CADet, fullName: 'Synthetic Test Cadet', regimentalNumber: `TEST-${CADet}`, collegeRollNumber: `ROLL-${CADet}`, email: 'cadet.fullschema@ncc.local.test', year: 'FE', branch: 'TEST', platoonName: 'Alpha', passwordHash: 'synthetic-not-used', role: 'CADET', status: 'ACTIVE', emailVerified: true },
      { id: OUTSIDER, fullName: 'Synthetic Out-of-scope Cadet', regimentalNumber: `TEST-${OUTSIDER}`, collegeRollNumber: `ROLL-${OUTSIDER}`, email: 'outsider.fullschema@ncc.local.test', year: 'FE', branch: 'TEST', platoonName: 'Alpha', passwordHash: 'synthetic-not-used', role: 'CADET', status: 'ACTIVE', emailVerified: true },
    ] });
    await prisma.seniorAssignment.create({ data: { seniorId: SENIOR, cadetId: CADet } });
    tokens.set(SENIOR, await createAuth(SENIOR));
    tokens.set(UNAUTHORIZED, await createAuth(UNAUTHORIZED));
    tokens.set(CADet, await createAuth(CADet));
    tokens.set(OUTSIDER, await createAuth(OUTSIDER));

    // 1. Real route/auth middleware/selected-cadet service/crypto client/canonical writer succeed.
    responsePlan = matchedFrames();
    const { encrypted: firstEncrypted } = await resetLifecycle();
    const successSession = await createSession();
    const successResponse = await scan(successSession.id);
    assert.equal(successResponse.status, 200);
    assert.equal((await attendanceRows(successSession.id)).length, 1);
    assert.equal((await attendanceRows(successSession.id))[0].verificationMethod, 'BIOMETRIC_PROVIDER');
    assert.equal(await verificationAttempts(successSession.id), 1);
    assert.equal((await prisma.trainingSession.findUniqueOrThrow({ where: { id: successSession.id } })).presentCount, 1);
    console.log('[PASS 1] Authenticated real 1:1 route decrypted the selected template, accepted mocked frame inference, and committed one canonical biometric attendance plus one attempt/counter increment.');

    // 2. Authenticated but unauthorized CADET is rejected by route RBAC before inference.
    const unauthorizedSession = await createSession();
    const callsBeforeUnauthorized = await verificationAttempts(unauthorizedSession.id);
    const unauthorized = await scan(unauthorizedSession.id, tokens.get(UNAUTHORIZED)!);
    assert.equal(unauthorized.status, 403);
    assert.equal((await attendanceRows(unauthorizedSession.id)).length, 0);
    assert.equal(await verificationAttempts(unauthorizedSession.id), callsBeforeUnauthorized);
    console.log('[PASS 2] Real Express role middleware rejected an unauthorized cadet operator before inference or persistence.');

    // 3. Real server-derived Senior assignment scope rejects a different synthetic cadet.
    const outSession = await createSession();
    const outScope = await scan(outSession.id, tokens.get(SENIOR)!, OUTSIDER);
    assert.equal(outScope.status, 403);
    assert.equal((await attendanceRows(outSession.id)).length, 0);
    assert.equal(await verificationAttempts(outSession.id), 0);
    console.log('[PASS 3] Real assignment scope rejected an out-of-scope synthetic cadet before face inference.');

    // 4-6. Consent, revocation and enrollment are read from the migrated Prisma schema.
    const lifecycleSession = await createSession();
    await prisma.biometricConsent.deleteMany({ where: { subjectCadetId: CADet } });
    const noConsent = await scan(lifecycleSession.id);
    if (noConsent.status !== 409) {
      const sanitizedBody = await noConsent.text();
      throw new Error(`MISSING_CONSENT_EXPECTED_409_GOT_${noConsent.status}:${sanitizedBody}`);
    }
    assert.equal((await attendanceRows(lifecycleSession.id)).length, 0);
    await resetLifecycle();
    await prisma.biometricConsent.updateMany({ where: { subjectCadetId: CADet }, data: { revokedAt: new Date() } });
    const revoked = await scan(lifecycleSession.id);
    if (revoked.status !== 409) throw new Error(`REVOKED_CONSENT_EXPECTED_409_GOT_${revoked.status}:${await revoked.text()}`);
    await resetLifecycle();
    await prisma.biometricEnrollment.deleteMany({ where: { cadetId: CADet } });
    const noEnrollment = await scan(lifecycleSession.id);
    if (noEnrollment.status !== 404) throw new Error(`MISSING_ENROLLMENT_EXPECTED_404_GOT_${noEnrollment.status}:${await noEnrollment.text()}`);
    assert.equal((await attendanceRows(lifecycleSession.id)).length, 0);
    assert.equal(await verificationAttempts(lifecycleSession.id), 0);
    console.log('[PASS 4-6] Missing consent, revoked consent and missing enrollment were rejected by real Prisma reads with zero attendance/attempt writes.');

    // 7. Hold the actual face-service response after the selected enrollment is read; mutate its encrypted value.
    responsePlan = matchedFrames();
    const originalBinding = await resetLifecycle();
    const fingerprintSession = await createSession();
    const fingerprintGate = pauseInference(1);
    const staleFingerprintRequest = scan(fingerprintSession.id);
    await fingerprintGate.started;
    const changedCiphertext = await newEncryptedTemplate(originalBinding.consent.id);
    assert.notEqual(hash(changedCiphertext), hash(originalBinding.encrypted));
    await prisma.biometricEnrollment.update({ where: { cadetId: CADet }, data: { encryptedTemplate: changedCiphertext } });
    await prisma.biometricTemplate.update({ where: { cadetId: CADet }, data: { descriptor: changedCiphertext } });
    fingerprintGate.release();
    const fingerprintResponse = await staleFingerprintRequest;
    assert.equal(fingerprintResponse.status, 409);
    assert.equal((await attendanceRows(fingerprintSession.id)).length, 0);
    assert.equal(await verificationAttempts(fingerprintSession.id), 0);
    assert.equal((await prisma.trainingSession.findUniqueOrThrow({ where: { id: fingerprintSession.id } })).presentCount, 0);
    console.log('[PASS 7] Canonical writer rejected an old verification after the actual encrypted template fingerprint changed during inference.');

    // 8-9. Actual consensus rejects spoof veto and fewer than two matches.
    const consensusSession = await createSession();
    await resetLifecycle();
    responsePlan = spoofFrames();
    const spoof = await scan(consensusSession.id);
    assert.equal(spoof.status, 422);
    responsePlan = weakFrames();
    const insufficient = await scan(consensusSession.id);
    assert.equal(insufficient.status, 422);
    assert.equal((await attendanceRows(consensusSession.id)).length, 0);
    assert.equal(await verificationAttempts(consensusSession.id), 0);
    assert.equal((await prisma.trainingSession.findUniqueOrThrow({ where: { id: consensusSession.id } })).presentCount, 0);
    console.log('[PASS 8-9] Real consensus vetoed any SPOOF_SUSPECTED frame and rejected fewer than two PAD-passed matches; no attendance artifacts were written.');

    // 10. Concurrent duplicate scans both verify, but the canonical transaction/unique key commits one.
    await resetLifecycle();
    const duplicateSession = await createSession();
    responsePlan = matchedFrames();
    const duplicateGate = pauseInference(2);
    const duplicateRequests = [scan(duplicateSession.id), scan(duplicateSession.id)];
    await duplicateGate.started;
    duplicateGate.release();
    const duplicateResponses = await Promise.all(duplicateRequests);
    assert.deepEqual(duplicateResponses.map((item) => item.status).sort(), [200, 409]);
    assert.equal((await attendanceRows(duplicateSession.id)).length, 1);
    assert.equal(await verificationAttempts(duplicateSession.id), 1);
    assert.equal((await prisma.trainingSession.findUniqueOrThrow({ where: { id: duplicateSession.id } })).presentCount, 1);
    console.log('[PASS 10] Two actual authenticated concurrent scans produced one attendance row, one verification attempt and one counter increment.');

    // 11. Manual attendance remains on its independent authenticated route without biometric enrollment.
    await prisma.biometricConsent.deleteMany({ where: { subjectCadetId: CADet } });
    await prisma.biometricEnrollment.deleteMany({ where: { cadetId: CADet } });
    await prisma.biometricTemplate.deleteMany({ where: { cadetId: CADet } });
    const manualSession = await createSession();
    const manualResponse = await authFetch(`/api/attendance/sessions/${manualSession.id}/mark`, tokens.get(SENIOR)!, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cadetId: CADet, status: 'PRESENT' }),
    });
    assert.equal(manualResponse.status, 200);
    const manualRows = await attendanceRows(manualSession.id);
    assert.equal(manualRows.length, 1);
    assert.notEqual(manualRows[0].verificationMethod, 'BIOMETRIC_PROVIDER');
    assert.equal(await verificationAttempts(manualSession.id), 0);
    assert.equal((await prisma.trainingSession.findUniqueOrThrow({ where: { id: manualSession.id } })).presentCount, 1);
    console.log('[PASS 11] Manual attendance committed independently with no consent, enrollment, inference call or biometric attempt.');

    // Race A: hold the final audit insert so the canonical attendance transaction
    // has already taken lifecycle locks and inserted attendance, but has not committed.
    responsePlan = matchedFrames();
    await resetLifecycle();
    const scanFirstSession = await createSession();
    const sessionLockReady = deferred<void>();
    const releaseSessionLock = deferred<void>();
    const sessionLocker = observer.$transaction(async (tx) => {
      await tx.$executeRaw`LOCK TABLE public."AuditLog" IN ACCESS EXCLUSIVE MODE`;
      sessionLockReady.resolve();
      await releaseSessionLock.promise;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 20_000 });
    await sessionLockReady.promise;
    const scanFirstRequest = scan(scanFirstSession.id);
    await waitFor('attendance audit insert waits after lifecycle locks and attendance insert', async () => {
      const rows = await observer.$queryRaw<Array<{ count: bigint }>>`SELECT count(*)::bigint AS count FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND cardinality(pg_blocking_pids(pid)) > 0`;
      return Number(rows[0].count) >= 1;
    });
    const withdrawalToken = tokens.get(CADet)!;
    const withdrawalFirstRequest = authFetch(`/api/attendance/biometrics/${CADet}`, withdrawalToken, { method: 'DELETE' });
    await waitFor('withdrawal waits behind attendance lifecycle lock', async () => {
      const rows = await observer.$queryRaw<Array<{ count: bigint }>>`SELECT count(*)::bigint AS count FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND cardinality(pg_blocking_pids(pid)) > 0`;
      return Number(rows[0].count) >= 2;
    });
    releaseSessionLock.resolve();
    const [scanFirstResponse, withdrawalAfterScanResponse] = await Promise.all([scanFirstRequest, withdrawalFirstRequest]);
    await sessionLocker;
    assert.equal(scanFirstResponse.status, 200);
    assert.equal(withdrawalAfterScanResponse.status, 200);
    assert.equal((await attendanceRows(scanFirstSession.id)).length, 1);
    assert.equal((await prisma.biometricEnrollment.findUniqueOrThrow({ where: { cadetId: CADet } })).status, 'REVOKED');
    assert.equal((await prisma.biometricConsent.findMany({ where: { subjectCadetId: CADet, revokedAt: null } })).length, 0);
    assert.equal((await prisma.trainingSession.findUniqueOrThrow({ where: { id: scanFirstSession.id } })).presentCount, 1);
    console.log('[PASS RACE A] Actual attendance transaction held lifecycle locks through commit; authenticated withdrawal waited and committed afterward.');

    // Race B: withdrawal wins while the old verification is still at mocked inference.
    await resetLifecycle();
    const withdrawalFirstSession = await createSession();
    const consentGate = pauseInference(1);
    const oldScanDuringWithdrawal = scan(withdrawalFirstSession.id);
    await consentGate.started;
    const withdrawalResponse = await authFetch(`/api/attendance/biometrics/${CADet}`, tokens.get(CADet)!, { method: 'DELETE' });
    assert.equal(withdrawalResponse.status, 200);
    consentGate.release();
    const withdrawnScanResponse = await oldScanDuringWithdrawal;
    assert.equal(withdrawnScanResponse.status, 409);
    assert.equal((await attendanceRows(withdrawalFirstSession.id)).length, 0);
    assert.equal(await verificationAttempts(withdrawalFirstSession.id), 0);
    assert.equal((await prisma.biometricEnrollment.findUniqueOrThrow({ where: { cadetId: CADet } })).encryptedTemplate, null);
    console.log('[PASS RACE B] Actual subject withdrawal committed before attendance persistence; the in-flight old verification was rejected with no write.');

    // Race C: staff revocation also serializes against the in-flight verification.
    await resetLifecycle();
    const revokeSession = await createSession();
    const revokeGate = pauseInference(1);
    const scanDuringStaffRevocation = scan(revokeSession.id);
    await revokeGate.started;
    const staffRevoke = await authFetch(`/api/attendance/biometrics/${CADet}`, tokens.get(SENIOR)!, { method: 'DELETE' });
    assert.equal(staffRevoke.status, 200);
    revokeGate.release();
    assert.equal((await scanDuringStaffRevocation).status, 409);
    assert.equal((await attendanceRows(revokeSession.id)).length, 0);
    assert.equal(await verificationAttempts(revokeSession.id), 0);
    assert.equal((await prisma.biometricEnrollment.findUniqueOrThrow({ where: { cadetId: CADet } })).status, 'REVOKED');
    console.log('[PASS RACE C] Actual scoped staff enrollment revocation committed before attendance persistence; stale verification wrote nothing.');

    // Race D: old proof is held through withdrawal, fresh subject consent and actual five-frame staff enrollment.
    await resetLifecycle();
    const reenrollSession = await createSession();
    const oldProofGate = pauseInference(1);
    const scanUsingOldEnrollment = scan(reenrollSession.id);
    await oldProofGate.started;
    const revokedForReenroll = await authFetch(`/api/attendance/biometrics/${CADet}`, tokens.get(CADet)!, { method: 'DELETE' });
    assert.equal(revokedForReenroll.status, 200);
    const policyResponse = await authFetch('/api/biometric/policy', tokens.get(CADet)!);
    assert.equal(policyResponse.status, 200);
    const policy = await policyResponse.json() as { policyVersion: string; policyTextHash: string };
    assert.equal(policy.policyVersion, BIOMETRIC_CONSENT_POLICY_VERSION);
    const consentResponse = await authFetch('/api/biometric/consent', tokens.get(CADet)!, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ subjectCadetId: CADet, providerType: 'SUBJECT', policyVersion: policy.policyVersion, policyTextHash: policy.policyTextHash }),
    });
    assert.equal(consentResponse.status, 201);
    const enrollmentForm = new FormData();
    enrollmentForm.set('cadetId', CADet);
    for (let i = 0; i < 5; i++) enrollmentForm.append('frames', new Blob([JPEG], { type: 'image/jpeg' }), `synthetic-enrollment-${i}.jpg`);
    const enrollmentResponse = await authFetch('/api/attendance/biometrics/volunteer/enroll', tokens.get(SENIOR)!, { method: 'POST', body: enrollmentForm });
    assert.equal(enrollmentResponse.status, 201);
    const activeAfterReenroll = await prisma.biometricEnrollment.findUniqueOrThrow({ where: { cadetId: CADet } });
    assert.equal(activeAfterReenroll.status, 'ENROLLED');
    assert.notEqual(activeAfterReenroll.consentGrantId, null);
    oldProofGate.release();
    const oldProofResponse = await scanUsingOldEnrollment;
    assert.equal(oldProofResponse.status, 409);
    assert.equal((await attendanceRows(reenrollSession.id)).length, 0);
    assert.equal(await verificationAttempts(reenrollSession.id), 0);
    console.log('[PASS RACE D] Real consent plus five-frame enrollment replaced lifecycle state while old inference was pending; old proof could not record attendance.');

    // Race E: a second scan races the canonical unique session/cadet write.
    const concurrentSession = await createSession();
    responsePlan = matchedFrames();
    const concurrentGate = pauseInference(2);
    const concurrentScans = [scan(concurrentSession.id), scan(concurrentSession.id)];
    await concurrentGate.started;
    concurrentGate.release();
    const concurrentResults = await Promise.all(concurrentScans);
    assert.deepEqual(concurrentResults.map((item) => item.status).sort(), [200, 409]);
    assert.equal((await attendanceRows(concurrentSession.id)).length, 1);
    assert.equal(await verificationAttempts(concurrentSession.id), 1);
    assert.equal((await prisma.trainingSession.findUniqueOrThrow({ where: { id: concurrentSession.id } })).presentCount, 1);
    console.log('[PASS RACE E] Concurrent real-route scans committed one attendance row, attempt and counter update.');

    // Race F: close the session through its authenticated application endpoint while inference is pending.
    await resetLifecycle();
    const closeSession = await createSession();
    const closeGate = pauseInference(1);
    const scanDuringClose = scan(closeSession.id);
    await closeGate.started;
    const closeResponse = await authFetch(`/api/attendance/sessions/${closeSession.id}/end`, tokens.get(SENIOR)!, { method: 'POST' });
    assert.equal(closeResponse.status, 200);
    closeGate.release();
    const closedScan = await scanDuringClose;
    assert.notEqual(closedScan.status, 200, `closed session must reject scan: ${await closedScan.text()}`);
    assert.equal(await verificationAttempts(closeSession.id), 0);
    const closedSession = await prisma.trainingSession.findUniqueOrThrow({ where: { id: closeSession.id } });
    assert.equal(closedSession.status, 'CLOSED');
    assert.equal(closedSession.presentCount, 0);
    assert.equal((await prisma.trainingAttendance.count({ where: { sessionId: closeSession.id, verificationMethod: 'BIOMETRIC_PROVIDER' } })), 0);
    console.log('[PASS RACE F] Actual session-ending route closed the session during inference; no biometric attendance/attempt or present counter was written.');

    // Race G: lease expires after initial authorization but before canonical persistence.
    await resetLifecycle();
    const leaseSession = await createSession();
    const leaseGate = pauseInference(1);
    const scanDuringLeaseExpiry = scan(leaseSession.id);
    await leaseGate.started;
    await prisma.trainingSession.update({ where: { id: leaseSession.id }, data: { operatorLockExpiresAt: new Date(Date.now() + 180) } });
    await wait(250);
    leaseGate.release();
    const leaseExpiredScan = await scanDuringLeaseExpiry;
    assert.notEqual(leaseExpiredScan.status, 200, `expired lease must reject scan: ${await leaseExpiredScan.text()}`);
    assert.equal((await attendanceRows(leaseSession.id)).length, 0);
    assert.equal(await verificationAttempts(leaseSession.id), 0);
    assert.equal((await prisma.trainingSession.findUniqueOrThrow({ where: { id: leaseSession.id } })).presentCount, 0);
    console.log('[PASS RACE G] Lease expiry during inference failed the canonical write boundary and left no partial attendance.');

    console.log('RESULT: 11 full-schema route/persistence scenarios and 7 application concurrency scenarios passed.');
  } finally {
    const activeGate = gate as InferenceGate | null;
    if (activeGate) activeGate.release.resolve(undefined);
    server.close();
    globalThis.fetch = nativeFetch;
    await Promise.all([prisma.$disconnect(), observer.$disconnect(), operator.$disconnect(), cadet.$disconnect()]);
  }
}

void run().catch((error) => {
  console.error(`Full-schema biometric integration failed: ${error instanceof Error ? error.stack || error.message : 'unknown error'}`);
  process.exitCode = 1;
});
