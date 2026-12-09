import assert from 'node:assert/strict';
import { isApplicationReviewStageAvailable } from '../services/reviewWorkflow.service';

const noReviews: any[] = [];
assert.equal(isApplicationReviewStageAvailable('SENIOR', 'UNDER_REVIEW', noReviews), true);
assert.equal(isApplicationReviewStageAvailable('PLATOON_SENIOR', 'UNDER_REVIEW', noReviews), false);
assert.equal(isApplicationReviewStageAvailable('ADMIN_ANO', 'UNDER_REVIEW', noReviews), false);

const afterSenior = [
  { stage: 'SENIOR_REVIEW', action: 'FORWARD', createdAt: new Date('2026-12-01T10:00:00Z') },
];
assert.equal(isApplicationReviewStageAvailable('SENIOR', 'UNDER_REVIEW', afterSenior), false);
assert.equal(isApplicationReviewStageAvailable('PLATOON_SENIOR', 'UNDER_REVIEW', afterSenior), true);
assert.equal(isApplicationReviewStageAvailable('ADMIN_ANO', 'UNDER_REVIEW', afterSenior), false);

const afterPlatoon = [
  ...afterSenior,
  { stage: 'PLATOON_SENIOR_REVIEW', action: 'FORWARD', createdAt: new Date('2026-12-01T11:00:00Z') },
];
assert.equal(isApplicationReviewStageAvailable('SENIOR', 'ANO_REVIEW', afterPlatoon), false);
assert.equal(isApplicationReviewStageAvailable('PLATOON_SENIOR', 'ANO_REVIEW', afterPlatoon), false);
assert.equal(isApplicationReviewStageAvailable('ADMIN_ANO', 'ANO_REVIEW', afterPlatoon), true);

const afterReturn = [
  ...afterPlatoon,
  { stage: 'ANO_FINAL_APPROVAL', action: 'RETURN', createdAt: new Date('2026-12-01T12:00:00Z') },
];
assert.equal(isApplicationReviewStageAvailable('SENIOR', 'RETURNED', afterReturn), true);
assert.equal(isApplicationReviewStageAvailable('PLATOON_SENIOR', 'RETURNED', afterReturn), false);

console.log('PASS: registration review proceeds Senior -> Platoon Senior -> Admin/ANO, with a new cycle after return.');
