import assert from 'node:assert/strict';
import { isApplicationReviewStageAvailable, currentReviewCycle } from '../services/reviewWorkflow.service';

const event = (stage: string, action: string, createdAt: string) => ({ stage, action, createdAt });
const seniorForward = event('SENIOR_REVIEW', 'FORWARD', '2026-12-01T10:00:00Z');
const platoonForward = event('PLATOON_SENIOR_REVIEW', 'FORWARD', '2026-12-01T11:00:00Z');

assert.equal(isApplicationReviewStageAvailable('SENIOR', 'UNDER_REVIEW', []), true);
assert.equal(isApplicationReviewStageAvailable('PLATOON_SENIOR', 'UNDER_REVIEW', []), false);
assert.equal(isApplicationReviewStageAvailable('SENIOR', 'UNDER_REVIEW', [seniorForward]), false);
assert.equal(isApplicationReviewStageAvailable('PLATOON_SENIOR', 'UNDER_REVIEW', [seniorForward]), true);
assert.equal(isApplicationReviewStageAvailable('ADMIN_ANO', 'ANO_REVIEW', [seniorForward]), false);
assert.equal(isApplicationReviewStageAvailable('ADMIN_ANO', 'ANO_REVIEW', [seniorForward, platoonForward]), true);
assert.equal(isApplicationReviewStageAvailable('ADMIN_ANO', 'ANO_REVIEW', [
  event('SENIOR_FORWARDED', 'FORWARD', '2026-12-01T10:00:00Z'),
  event('PLATOON_SENIOR_FORWARDED', 'FORWARD', '2026-12-01T11:00:00Z'),
]), true, 'legacy forwarded stage names remain reviewable');
assert.equal(isApplicationReviewStageAvailable('ADMIN_ANO', 'ACTIVE', [seniorForward, platoonForward]), false);
assert.equal(isApplicationReviewStageAvailable('SENIOR', 'UNDER_REVIEW', [seniorForward, platoonForward]), false);

const returnedCycle = currentReviewCycle([
  seniorForward,
  event('PLATOON_SENIOR_REVIEW', 'RETURN', '2026-12-01T11:00:00Z'),
]);
assert.equal(returnedCycle.length, 0, 'return starts a fresh review cycle');
assert.equal(isApplicationReviewStageAvailable('SENIOR', 'RETURNED', [seniorForward, event('PLATOON_SENIOR_REVIEW', 'RETURN', '2026-12-01T11:00:00Z')]), true);
assert.equal(isApplicationReviewStageAvailable('PLATOON_SENIOR', 'RETURNED', [seniorForward, event('PLATOON_SENIOR_REVIEW', 'RETURN', '2026-12-01T11:00:00Z')]), false);

assert.equal(isApplicationReviewStageAvailable('SENIOR', 'HOLD', []), true);
assert.equal(isApplicationReviewStageAvailable('SENIOR', 'REJECTED', []), false);

console.log('PASS: queue eligibility enforces Senior → Platoon Senior → Admin and resets after return.');
