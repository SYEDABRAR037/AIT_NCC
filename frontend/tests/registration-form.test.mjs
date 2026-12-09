import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const componentPath = new URL('../src/components/auth/RegisterModal.tsx', import.meta.url);
const component = await readFile(componentPath, 'utf8');

test('registration form no longer collects optional profile or prior-enrollment details', () => {
  assert.doesNotMatch(component, /type="file"|profilePhoto|enrollmentDetails|<textarea/i);
  assert.doesNotMatch(component, /CADET UNIFORM \/ PROFILE PHOTO|NCC ENROLLMENT DETAILS & PRIOR CERTIFICATES/i);
  assert.doesNotMatch(component, /Biometric enrollment is optional|Face capture is not part of registration/i);
  assert.doesNotMatch(component, /Real PostgreSQL duplicate validation is active/i);
});

test('registration keeps email proof and routes the requested platoon without deprecated fields', () => {
  assert.match(component, /requestRegistrationOtp\('email'/);
  assert.match(component, /verifyRegistrationOtp\(activeOtp\.channel, activeOtp\.id, otp\)/);
  assert.match(component, /if \(!verifiedEmail \|\| !emailProofId\)/);
  assert.match(component, /name="requestedPlatoonName"/);
  assert.match(component, /platoon: formData\.requestedPlatoonName/);
  assert.match(component, /emailChallengeId: emailProofId/);
});
