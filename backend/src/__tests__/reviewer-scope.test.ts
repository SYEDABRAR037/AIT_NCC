import assert from 'node:assert/strict';
import { buildPendingApplicationsWhere, reviewerCanAccessCadet } from '../services/reviewerScope';

const initialQueue = {
  role: 'CADET',
  status: { in: ['UNDER_REVIEW', 'HOLD', 'RETURNED'] },
};

assert.deepEqual(buildPendingApplicationsWhere({ role: 'SENIOR' }), initialQueue);
assert.deepEqual(buildPendingApplicationsWhere({ role: 'PLATOON_SENIOR' }), initialQueue);
assert.deepEqual(
  buildPendingApplicationsWhere({ role: 'SENIOR' }),
  buildPendingApplicationsWhere({ role: 'PLATOON_SENIOR' }),
  'Senior and Platoon Senior use exactly the same initial-application query.',
);
assert.deepEqual(buildPendingApplicationsWhere({ role: 'ADMIN_ANO' }), {
  role: 'CADET',
  status: 'ANO_REVIEW',
});
assert.deepEqual(buildPendingApplicationsWhere({ role: 'CADET' }), { id: { in: [] } });

for (const role of ['SENIOR', 'PLATOON_SENIOR']) {
  for (const status of ['UNDER_REVIEW', 'HOLD', 'RETURNED']) {
    assert.equal(reviewerCanAccessCadet({ role, status }), true, `${role} can inspect ${status} regardless of assignment/platoon.`);
  }
  assert.equal(reviewerCanAccessCadet({ role, status: 'ANO_REVIEW' }), false, `${role} cannot re-forward a completed initial review.`);
  assert.equal(reviewerCanAccessCadet({ role, status: 'ACTIVE' }), false);
}
assert.equal(reviewerCanAccessCadet({ role: 'ADMIN_ANO', status: 'ANO_REVIEW' }), true);
assert.equal(reviewerCanAccessCadet({ role: 'ADMIN_ANO', status: 'UNDER_REVIEW' }), false);
assert.equal(reviewerCanAccessCadet({ role: 'CADET', status: 'UNDER_REVIEW' }), false);

console.log('Shared reviewer scope and Admin queue tests passed.');
