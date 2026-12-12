import './test-isolation-guard';
import assert from 'node:assert/strict';
import { enrollCadetFaceSelf } from '../controllers/biometricVolunteer.controller';
import { recordBiometricConsent } from '../controllers/biometricConsent.controller';
import { validateFiveJpegEnrollmentFrames } from '../services/biometricEnrollmentValidation.service';

const response = () => ({ statusCode: 200, body: undefined as any,
  status(code: number) { this.statusCode = code; return this; },
  json(body: unknown) { this.body = body; return this; },
});
const syntheticFrames = () => Array.from({ length: 5 }, (_, index) => {
  const buffer = Buffer.from([0xff, 0xd8, 0xff, index + 1]);
  return { buffer, mimetype: 'image/jpeg', size: buffer.length };
});
const assertValidationCode = (result: ReturnType<typeof validateFiveJpegEnrollmentFrames>, code: string) => {
  assert.equal(result.valid, false);
  if (!result.valid) assert.equal(result.code, code);
};

async function run(): Promise<void> {
  const fiveFrames = syntheticFrames();
  assert.deepEqual(validateFiveJpegEnrollmentFrames(fiveFrames), { valid: true });
  assertValidationCode(validateFiveJpegEnrollmentFrames(fiveFrames.slice(1)), 'FIVE_JPEG_SAMPLES_REQUIRED');
  assertValidationCode(validateFiveJpegEnrollmentFrames(fiveFrames.map((frame) => ({ ...frame, mimetype: 'image/png', buffer: Buffer.from(frame.buffer) }))), 'FIVE_JPEG_SAMPLES_REQUIRED');
  assertValidationCode(validateFiveJpegEnrollmentFrames([fiveFrames[0], fiveFrames[0], ...fiveFrames.slice(2)]), 'DUPLICATE_ENROLLMENT_FRAME');
  assertValidationCode(validateFiveJpegEnrollmentFrames(fiveFrames.map((frame) => ({ ...frame, buffer: Buffer.from([1, 2, 3, 4]), size: 4 }))), 'FIVE_JPEG_SAMPLES_REQUIRED');
  const tooLarge = Buffer.alloc(2 * 1024 * 1024 + 1); tooLarge[0] = 0xff; tooLarge[1] = 0xd8;
  assertValidationCode(validateFiveJpegEnrollmentFrames([...fiveFrames.slice(0, 4), { buffer: tooLarge, size: tooLarge.length, mimetype: 'image/jpeg' }]), 'FIVE_JPEG_SAMPLES_REQUIRED');

  const unauthenticated = response();
  await enrollCadetFaceSelf({ body: {}, files: [] } as any, unauthenticated as any);
  assert.equal(unauthenticated.statusCode, 401);

  const staff = response();
  await enrollCadetFaceSelf({ user: { id: 'SYNTH-STAFF', role: 'SENIOR' }, body: {}, files: [] } as any, staff as any);
  assert.equal(staff.statusCode, 403);

  const clientSelectedSubject = response();
  await enrollCadetFaceSelf({ user: { id: 'SYNTH-CADET-A', role: 'CADET' }, body: { cadetId: 'SYNTH-CADET-B' }, files: syntheticFrames() } as any, clientSelectedSubject as any);
  assert.equal(clientSelectedSubject.statusCode, 400);
  assert.equal(clientSelectedSubject.body.code, 'SUBJECT_ID_NOT_ACCEPTED');

  const clientSelectedConsentSubject = response();
  await recordBiometricConsent({ user: { id: 'SYNTH-CADET-A', role: 'CADET' }, body: { subjectCadetId: 'SYNTH-CADET-B' } } as any, clientSelectedConsentSubject as any);
  assert.equal(clientSelectedConsentSubject.statusCode, 400);
  assert.equal(clientSelectedConsentSubject.body.code, 'SUBJECT_ID_NOT_ACCEPTED');
  const staffConsent = response();
  await recordBiometricConsent({ user: { id: 'SYNTH-STAFF', role: 'SENIOR' }, body: { purpose: 'ATTENDANCE_1_TO_1' } } as any, staffConsent as any);
  assert.equal(staffConsent.statusCode, 403, 'staff cannot grant a cadet consent');

  // NODE_ENV=test leaves all provider, model/PAD and policy gates closed. The real handler rejects before Prisma or inference.
  const providerClosed = response();
  await enrollCadetFaceSelf({ user: { id: 'SYNTH-CADET-A', role: 'CADET' }, body: {}, files: syntheticFrames() } as any, providerClosed as any);
  assert.equal(providerClosed.statusCode, 503);
  assert.equal(providerClosed.body.code, 'BIOMETRIC_PROVIDER_NOT_CLEARED');
  console.log('[PASS] Synthetic self-enrollment identity, payload validation, consent/provider gate, and no-client-subject contract. No inference or database used.');
}

void run().catch((error) => { console.error(error); process.exitCode = 1; });
