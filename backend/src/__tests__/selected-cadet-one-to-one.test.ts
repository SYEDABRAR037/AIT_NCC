import './test-isolation-guard';
import assert from 'node:assert/strict';
import { evaluateOneToOneConsensus } from '../services/biometricOneToOneConsensus.service';
import {
  SelectedCadetEnrollment,
  SelectedCadetVerificationError,
  verifySelectedCadetFace,
} from '../services/biometricSelectedCadetVerification.service';

const frame = (verdict: string, padPassed: boolean | null, confidence: number | null = null) => ({
  verdict,
  pad_passed: padPassed,
  confidence,
  liveness_score: padPassed === null ? null : padPassed ? .9 : .1,
  quality_score: padPassed === null || verdict === 'SPOOF_SUSPECTED' ? null : .8,
});
const validResults = { results: [frame('MATCH', true, .9), frame('MATCH', true, .8), frame('NO_MATCH', true, .1)] };

async function run(): Promise<void> {
  assert.deepEqual(evaluateOneToOneConsensus(validResults), {
    accepted: true, votes: 2, confidence: .9, reason: 'MATCH',
  });
  assert.deepEqual(evaluateOneToOneConsensus({ results: [
    frame('MATCH', true, .9), frame('SPOOF_SUSPECTED', false), frame('MATCH', true, .8),
  ] }), { accepted: false, votes: 0, confidence: null, reason: 'PAD_FAILURE' });
  assert.deepEqual(evaluateOneToOneConsensus({ results: [
    frame('MATCH', true, .9), frame('SPOOF_SUSPECTED', false), frame('NO_MATCH', true, .1),
  ] }), { accepted: false, votes: 0, confidence: null, reason: 'PAD_FAILURE' });
  assert.deepEqual(evaluateOneToOneConsensus({ results: [
    frame('SPOOF_SUSPECTED', false), frame('MATCH', true, .8), frame('NO_MATCH', true, .1),
  ] }), { accepted: false, votes: 0, confidence: null, reason: 'PAD_FAILURE' });
  assert.equal(evaluateOneToOneConsensus({ results: [frame('MATCH', true, .9)] }).reason, 'INVALID_RESPONSE');

  const enrollment: SelectedCadetEnrollment = {
    id: 'ENROLLMENT-1',
    cadetId: 'SELECTED-CADET',
    status: 'ENROLLED',
    revokedAt: null,
    consentGrantId: 'CONSENT-1',
    encryptedTemplate: 'nccbio:v1:synthetic-envelope',
    cadet: { id: 'SELECTED-CADET', role: 'CADET', status: 'ACTIVE' },
    consent: {
      id: 'CONSENT-1', subjectCadetId: 'SELECTED-CADET', purpose: 'ATTENDANCE_1_TO_1',
      providerType: 'SUBJECT', revokedAt: null,
    },
  };
  let queriedIds: string[] = [];
  let verifierCalls = 0;
  const dependencies = {
    findEnrollment: async (cadetId: string) => {
      queriedIds.push(cadetId);
      return cadetId === enrollment.cadetId ? enrollment : null;
    },
    verify: async (cadetId: string, envelope: string, frames: Buffer[]) => {
      verifierCalls += 1;
      assert.equal(cadetId, enrollment.cadetId);
      assert.equal(envelope, enrollment.encryptedTemplate);
      assert.equal(frames.length, 3);
      return validResults as any;
    },
  };
  const verified = await verifySelectedCadetFace({
    cadetId: 'SELECTED-CADET', authorizedCadetIds: new Set(['SELECTED-CADET']),
    frames: [Buffer.from('a'), Buffer.from('b'), Buffer.from('c')],
  }, dependencies);
  assert.equal(verified.accepted, true);
  assert.deepEqual(verified.binding, {
    cadetId: 'SELECTED-CADET',
    enrollmentId: 'ENROLLMENT-1',
    consentGrantId: 'CONSENT-1',
    encryptedTemplateSha256: require('crypto').createHash('sha256').update(enrollment.encryptedTemplate).digest('hex'),
    purpose: 'ATTENDANCE_1_TO_1',
  });
  assert.deepEqual(queriedIds, ['SELECTED-CADET']);
  assert.equal(verifierCalls, 1);

  queriedIds = [];
  await assert.rejects(
    verifySelectedCadetFace({ cadetId: 'OUT-OF-SCOPE', authorizedCadetIds: new Set(), frames: [] }, dependencies),
    (error: unknown) => error instanceof SelectedCadetVerificationError && error.code === 'CADET_OUT_OF_SCOPE',
  );
  assert.deepEqual(queriedIds, [], 'out-of-scope selected IDs must be rejected before querying enrollment');

  for (const mutate of [
    (row: SelectedCadetEnrollment) => ({ ...row, cadetId: 'OTHER-CADET' }),
    (row: SelectedCadetEnrollment) => ({ ...row, cadet: { ...row.cadet, id: 'OTHER-CADET' } }),
    (row: SelectedCadetEnrollment) => ({ ...row, status: 'REVOKED' }),
    (row: SelectedCadetEnrollment) => ({ ...row, revokedAt: new Date() }),
    (row: SelectedCadetEnrollment) => ({ ...row, encryptedTemplate: null }),
    (row: SelectedCadetEnrollment) => ({ ...row, cadet: { ...row.cadet, role: 'SENIOR' } }),
    (row: SelectedCadetEnrollment) => ({ ...row, cadet: { ...row.cadet, status: 'UNDER_REVIEW' } }),
    (row: SelectedCadetEnrollment) => ({ ...row, consent: { ...row.consent!, revokedAt: new Date() } }),
    (row: SelectedCadetEnrollment) => ({ ...row, consent: null }),
    (row: SelectedCadetEnrollment) => ({ ...row, consentGrantId: null }),
    (row: SelectedCadetEnrollment) => ({ ...row, consent: { ...row.consent!, purpose: 'OTHER' } }),
    (row: SelectedCadetEnrollment) => ({ ...row, consent: { ...row.consent!, providerType: 'GUARDIAN' } }),
    (row: SelectedCadetEnrollment) => ({ ...row, consent: { ...row.consent!, subjectCadetId: 'OTHER' } }),
    (row: SelectedCadetEnrollment) => ({ ...row, consentGrantId: 'OTHER-CONSENT' }),
  ]) {
    let called = false;
    await assert.rejects(verifySelectedCadetFace({
      cadetId: 'SELECTED-CADET', authorizedCadetIds: new Set(['SELECTED-CADET']), frames: [],
    }, {
      findEnrollment: async () => mutate(enrollment) as SelectedCadetEnrollment,
      verify: async () => { called = true; return validResults as any; },
    }));
    assert.equal(called, false, 'ineligible enrollment/consent must fail before contacting the face service');
  }

  console.log('[PASS] Selected-cadet verification reads one scoped enrollment, validates consent state, applies spoof-veto 2-of-3 consensus, and does not persist from the service.');
}

void run().catch((error) => { console.error(error); process.exitCode = 1; });
