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
  BiometricPayload,
  encryptBiometricPayload,
  SFACE_DESCRIPTOR_FORMAT,
} from '../services/biometricCrypto.service';
import {
  FACE_API_MODEL_NAME,
  FACE_API_MODEL_VERSION,
} from '../services/legacyFaceApiMetadata.service';
import {
  SFACE_MODEL_NAME,
  SFACE_MODEL_VERSION,
  SFACE_PROVIDER_ID,
} from '../services/sfaceRecognition.service';

const hostedMarkers = [
  'RENDER', 'RENDER_SERVICE_ID', 'VERCEL', 'VERCEL_ENV', 'NETLIFY', 'CONTEXT',
  'AWS_EXECUTION_ENV', 'AWS_LAMBDA_FUNCTION_NAME', 'K_SERVICE', 'GAE_ENV', 'DYNO',
  'WEBSITE_INSTANCE_ID', 'FLY_APP_NAME', 'RAILWAY_ENVIRONMENT',
];
const syntheticDescriptor = Array.from({ length: 128 }, (_, index) => index === 0 ? 1 : 0);
const expectedStatuses = new Map<string, string>();

function requireDisposableDatabase(): string {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.PURE_MOCK_TEST, 'true');
  for (const marker of hostedMarkers) assert.equal(process.env[marker], undefined, `hosted marker ${marker} blocks DB integration`);
  assert.equal(BIOMETRIC_1_TO_N_POLICY_PUBLISHED, false, 'the 1:N policy gate must remain closed');
  for (const flag of ['BIOMETRICS_ENABLED', 'FACE_MODEL_ARTIFACTS_CLEARED', 'PAD_MODEL_ARTIFACTS_CLEARED']) {
    assert.notEqual(process.env[flag], 'true', `${flag} must remain closed`);
  }
  const url = process.env.DISPOSABLE_TEST_DATABASE_URL || '';
  validateDisposableTestDatabase(url);
  const parsed = new URL(url);
  assert.equal(parsed.hostname, '127.0.0.1');
  assert.match(parsed.pathname.slice(1), /^ncc_biometric_test_[a-z0-9_]+$/);
  assert.equal(process.env.DATABASE_URL, url);
  assert.equal(process.env.DIRECT_URL, url);
  assert.equal(process.env.ALLOW_DISPOSABLE_TEST_DB, 'true');
  assert.equal(process.env.NCC_DISPOSABLE_DB_CONFIRMATION, DISPOSABLE_DB_CONFIRMATION);
  return url;
}

async function run(): Promise<void> {
  const databaseUrl = requireDisposableDatabase();
  const savedEnv = new Map<string, string | undefined>();
  const envSet = (key: string, value: string) => {
    savedEnv.set(key, process.env[key]);
    process.env[key] = value;
  };
  envSet('JWT_SECRET', randomBytes(48).toString('hex'));
  envSet('BIOMETRIC_ENCRYPTION_ACTIVE_KEY_ID', 'readiness-test-key');
  envSet('BIOMETRIC_ENCRYPTION_KEYS', JSON.stringify({ 'readiness-test-key': Buffer.alloc(32, 29).toString('base64') }));

  const databaseIdentity = await prisma.$queryRaw<Array<{ database: string; version: string }>>(Prisma.sql`
    SELECT current_database() AS database, current_setting('server_version') AS version
  `);
  assert.equal(databaseIdentity[0]?.database, new URL(databaseUrl).pathname.slice(1));
  console.log(`[DB] loopback=127.0.0.1 database=${databaseIdentity[0].database} PostgreSQL=${databaseIdentity[0].version}`);

  const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
  const seniorId = `ready-${suffix}-senior`;
  const platoonSeniorId = `ready-${suffix}-platoon-senior`;
  const outsiderSeniorId = `ready-${suffix}-outsider`;
  const adminId = `ready-${suffix}-admin`;
  const unauthorizedCadetId = `ready-${suffix}-unauthorized`;
  const seniorCadetIds: string[] = [];
  const allFixtureCadetIds: string[] = [];
  const consentIds: string[] = [];
  const authSessionIds: string[] = [];
  const platoonName = `Readiness-${suffix}`;
  const platoonId = `ready-${suffix}-platoon`;
  let server: any;

  try {
    const createUser = (id: string, role: 'ADMIN_ANO' | 'PLATOON_SENIOR' | 'SENIOR' | 'CADET', platoonNameValue: string | null) =>
      prisma.user.create({ data: {
        id, fullName: `Synthetic ${id}`, regimentalNumber: `SYN-${id}`,
        collegeRollNumber: `ROLL-${id}`, email: `${id}@example.invalid`, year: 'Synthetic', branch: 'Synthetic',
        platoonName: platoonNameValue || 'Synthetic', passwordHash: 'synthetic-test-only', role,
        status: 'ACTIVE', emailVerified: true,
      } });

    const [senior, platoonSenior, outsider, admin, unauthorizedCadet] = await Promise.all([
      createUser(seniorId, 'SENIOR', 'Synthetic'),
      createUser(platoonSeniorId, 'PLATOON_SENIOR', platoonName),
      createUser(outsiderSeniorId, 'SENIOR', 'Unassigned'),
      createUser(adminId, 'ADMIN_ANO', 'Administration'),
      createUser(unauthorizedCadetId, 'CADET', platoonName),
    ]);
    await prisma.platoon.create({ data: { id: platoonId, name: platoonName, description: 'Synthetic readiness test only' } });
    await prisma.platoonSeniorAssignment.create({ data: { platoonSeniorId: platoonSenior.id, platoonId } });

    const consentFor = async (cadetId: string, overrides: Record<string, unknown> = {}) => {
      const row = await prisma.biometricConsent.create({ data: {
        subjectCadetId: cadetId,
        purpose: 'ATTENDANCE_1_TO_N',
        providerType: 'SUBJECT',
        policyVersion: BIOMETRIC_1_TO_N_POLICY_VERSION,
        policyTextHash: BIOMETRIC_1_TO_N_POLICY_HASH,
        consentedAt: new Date(Date.now() - 60_000),
        ...overrides,
      } as any });
      consentIds.push(row.id);
      return row;
    };

    const encryptedFor = (cadetId: string, consent: any, options: {
      modelName?: string; modelVersion?: string; descriptorFormat?: string;
    } = {}) => {
      const payload: BiometricPayload = {
        descriptor: [...syntheticDescriptor],
        modelName: options.modelName || SFACE_MODEL_NAME,
        modelVersion: options.modelVersion || SFACE_MODEL_VERSION,
        descriptorFormat: options.descriptorFormat || SFACE_DESCRIPTOR_FORMAT,
        captureStatus: 'SERVER_VERIFIED',
        consent: {
          subjectId: cadetId, purpose: 'ATTENDANCE_1_TO_N', policyVersion: consent.policyVersion,
          consentedAt: consent.consentedAt.toISOString(), recordedById: cadetId, recordedByRole: 'CADET',
        },
      };
      return encryptBiometricPayload(payload, cadetId, {
        activeKeyId: 'readiness-test-key', keys: { 'readiness-test-key': Buffer.alloc(32, 29) },
      });
    };

    const fixture = async (label: string, expected: string, options: {
      consent?: false | Record<string, unknown>;
      enrollment?: false | { providerId?: string; status?: string; revokedAt?: Date | null; enrolledAt?: Date; encryptedTemplate?: string };
      payload?: { modelName?: string; modelVersion?: string; descriptorFormat?: string };
      platoon?: string;
      seniorAssigned?: boolean;
    } = {}) => {
      const id = `ready-${suffix}-${label}`;
      const cadet = await createUser(id, 'CADET', options.platoon || platoonName);
      allFixtureCadetIds.push(id);
      if (options.seniorAssigned !== false) {
        seniorCadetIds.push(id);
        await prisma.seniorAssignment.create({ data: { seniorId: senior.id, cadetId: id } });
      }
      let consent: any = null;
      if (options.consent !== false) consent = await consentFor(id, options.consent || {});
      if (options.enrollment !== false && options.enrollment) {
        const stored = options.enrollment;
        await prisma.biometricEnrollment.create({ data: {
          cadetId: id,
          consentGrantId: consent?.id || null,
          status: stored.status || 'ENROLLED',
          encryptedTemplate: stored.encryptedTemplate || (consent ? encryptedFor(id, consent, options.payload) : 'malformed-test-ciphertext'),
          providerId: stored.providerId || SFACE_PROVIDER_ID,
          enrolledAt: stored.enrolledAt || new Date(),
          revokedAt: stored.revokedAt || null,
          qualityScore: 0.91,
        } });
      }
      expectedStatuses.set(id, expected);
      return cadet;
    };

    await fixture('valid', 'PROVIDER_NOT_CLEARED', { enrollment: {} });
    await fixture('missing-enrollment', 'NOT_ENROLLED');
    await fixture('missing-consent', 'CONSENT_REQUIRED', { consent: false });
    await fixture('revoked-consent', 'CONSENT_REVOKED', { consent: { revokedAt: new Date() }, enrollment: false });
    await fixture('revoked-enrollment', 'NOT_ENROLLED', { enrollment: { status: 'REVOKED', revokedAt: new Date(), encryptedTemplate: null as any } });
    await fixture('stale-policy-version', 'CONSENT_REQUIRED', { consent: { policyVersion: 'stale-policy-version' }, enrollment: false });
    await fixture('stale-policy-hash', 'CONSENT_REQUIRED', { consent: { policyTextHash: 'stale-policy-hash' }, enrollment: false });
    await fixture('wrong-purpose', 'CONSENT_REQUIRED', { consent: { purpose: 'ATTENDANCE_1_TO_1' }, enrollment: false });
    await fixture('wrong-provider', 'ENROLLMENT_UNAVAILABLE', { enrollment: { providerId: 'legacy-faceapi-provider' } });
    await fixture('old-faceapi-descriptor', 'ENROLLMENT_UNAVAILABLE', { payload: { modelName: FACE_API_MODEL_NAME, modelVersion: FACE_API_MODEL_VERSION }, enrollment: {} });
    await fixture('old-sface-version', 'ENROLLMENT_UNAVAILABLE', { payload: { modelVersion: 'old-sface-version' }, enrollment: {} });
    await fixture('wrong-descriptor-format', 'ENROLLMENT_UNAVAILABLE', { payload: { descriptorFormat: 'face-api-float32-128-v1' }, enrollment: {} });
    await fixture('malformed-ciphertext', 'ENROLLMENT_UNAVAILABLE', { enrollment: { encryptedTemplate: 'malformed-ciphertext' } });
    const staleCadet = await fixture('enrollment-before-consent', 'ENROLLMENT_UNAVAILABLE', { enrollment: { enrolledAt: new Date(Date.now() - 120_000) } });
    const platoonOnly = await fixture('platoon-only', 'CONSENT_REQUIRED', { seniorAssigned: false, consent: false });
    const outOfScope = await fixture('out-of-scope', 'CONSENT_REQUIRED', { platoon: `Other-${suffix}`, seniorAssigned: false });
    // Keep the out-of-scope fixture outside both officer scopes, but retain it in admin scope.
    assert.ok(staleCadet && platoonOnly && outOfScope);

    const actorTokens = new Map<string, string>();
    for (const actor of [senior, platoonSenior, outsider, admin, unauthorizedCadet]) {
      const auth = await prisma.authSession.create({ data: { userId: actor.id, expiresAt: new Date(Date.now() + 5 * 60_000) } });
      authSessionIds.push(auth.id);
      actorTokens.set(actor.id, jwt.sign({ userId: actor.id, sid: auth.id }, process.env.JWT_SECRET!, { algorithm: 'HS256', expiresIn: '4m' }));
    }

    const express = require('express') as typeof import('express');
    const biometricRoutes = (require('../routes/biometric.routes') as { default: import('express').Router }).default;
    const app = express();
    app.use(express.json());
    app.use('/api/biometric', biometricRoutes);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const getReadiness = (token?: string) => fetch(`${base}/api/biometric/enrollment/readiness`, {
      ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
      signal: AbortSignal.timeout(10_000),
    });

    const unauthenticated = await getReadiness();
    assert.equal(unauthenticated.status, 401);
    const forbiddenCadet = await getReadiness(actorTokens.get(unauthorizedCadet.id));
    assert.equal(forbiddenCadet.status, 403);

    const seniorResponse = await getReadiness(actorTokens.get(senior.id));
    assert.equal(seniorResponse.status, 200);
    const seniorBody = await seniorResponse.json() as any;
    assert.equal(seniorBody.providerCleared, false);
    const seniorRows = new Map((seniorBody.cadets as any[]).map((row) => [row.id, row]));
    assert.deepEqual([...seniorRows.keys()].sort(), [...seniorCadetIds].sort());
    for (const id of seniorCadetIds) assert.equal(seniorRows.get(id)?.status, expectedStatuses.get(id), `readiness response for ${id}`);
    for (const row of seniorBody.cadets) {
      assert.deepEqual(Object.keys(row).sort(), ['fullName', 'id', 'platoonName', 'regimentalNumber', 'status']);
    }
    assert.ok((seniorBody.cadets as any[]).every((row) => !Object.keys(row).some((key) => /encrypted|descriptor|embedding|image|frame/i.test(key))));

    const platoonResponse = await getReadiness(actorTokens.get(platoonSenior.id));
    assert.equal(platoonResponse.status, 200);
    const platoonRows = (await platoonResponse.json() as any).cadets as any[];
    const platoonIds = platoonRows.map((row) => row.id);
    assert.ok(platoonIds.includes(platoonOnly.id), 'Platoon Senior sees cadets in the assigned platoon even without individual SeniorAssignment');
    assert.equal(platoonRows.find((row) => row.id === platoonOnly.id)?.status, expectedStatuses.get(platoonOnly.id));
    assert.ok(!platoonIds.includes(outOfScope.id), 'Platoon Senior cannot see another platoon');
    assert.equal(platoonIds.includes(''), false);

    const outsiderResponse = await getReadiness(actorTokens.get(outsider.id));
    assert.equal(outsiderResponse.status, 200);
    assert.deepEqual((await outsiderResponse.json() as any).cadets, [], 'a Senior with no assigned cadets receives an empty list');
    const adminResponse = await getReadiness(actorTokens.get(admin.id));
    assert.equal(adminResponse.status, 200);
    const adminIds = new Set(((await adminResponse.json() as any).cadets as any[]).map((row) => row.id));
    assert.ok(adminIds.has(outOfScope.id), 'admin keeps the existing unit-wide scope');

    const storedValid = await prisma.biometricEnrollment.findUniqueOrThrow({ where: { cadetId: `ready-${suffix}-valid` } });
    assert.equal(storedValid.status, 'ENROLLED');
    assert.equal(storedValid.providerId, SFACE_PROVIDER_ID);
    assert.ok(storedValid.encryptedTemplate);
    const storedRevoked = await prisma.biometricConsent.findFirstOrThrow({ where: { subjectCadetId: `ready-${suffix}-revoked-consent` } });
    assert.ok(storedRevoked.revokedAt);
    console.log('[PASS] Synthetic PostgreSQL state maps to authenticated readiness responses for all consent, provider, descriptor, lifecycle, and payload cases.');
    console.log('[PASS] Senior, Platoon Senior, empty Senior, admin, unauthenticated, and non-operator scopes are enforced.');
    console.log('[PASS] Response contains no encrypted template or descriptor fields; the closed provider gate reports PROVIDER_NOT_CLEARED.');
  } finally {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.$transaction(async (tx) => {
      await tx.authSession.deleteMany({ where: { id: { in: authSessionIds } } });
      await tx.biometricEnrollment.deleteMany({ where: { cadetId: { in: allFixtureCadetIds } } });
      await tx.biometricConsent.deleteMany({ where: { id: { in: consentIds } } });
      await tx.seniorAssignment.deleteMany({ where: { seniorId: seniorId, cadetId: { in: seniorCadetIds } } });
      await tx.platoonSeniorAssignment.deleteMany({ where: { platoonSeniorId: platoonSeniorId, platoonId } });
      await tx.platoon.deleteMany({ where: { id: platoonId } });
      await tx.user.deleteMany({ where: { id: { in: [seniorId, platoonSeniorId, outsiderSeniorId, adminId, unauthorizedCadetId, ...allFixtureCadetIds] } } });
    });
    const residues = await Promise.all([
      prisma.user.count({ where: { id: { in: [seniorId, platoonSeniorId, outsiderSeniorId, adminId, unauthorizedCadetId, ...allFixtureCadetIds] } } }),
      prisma.biometricEnrollment.count({ where: { cadetId: { in: allFixtureCadetIds } } }),
      prisma.biometricConsent.count({ where: { id: { in: consentIds } } }),
      prisma.authSession.count({ where: { id: { in: authSessionIds } } }),
      prisma.platoon.count({ where: { id: platoonId } }),
    ]);
    assert.ok(residues.every((count) => count === 0), 'all synthetic readiness rows must be removed');
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await prisma.$disconnect();
  }
}

void run().catch((error) => {
  console.error('Disposable PostgreSQL readiness integration failed:', error);
  process.exitCode = 1;
});
