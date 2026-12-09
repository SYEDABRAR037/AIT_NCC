import assert from 'node:assert/strict';
import { nextApplicationStatus } from '../services/applicationReviewPolicy.service';

assert.equal(nextApplicationStatus('SENIOR', 'APPROVE'), 'ANO_REVIEW');
assert.equal(nextApplicationStatus('PLATOON_SENIOR', 'APPROVE'), 'ANO_REVIEW');
assert.equal(nextApplicationStatus('SENIOR', 'FORWARD'), 'ANO_REVIEW');
assert.equal(nextApplicationStatus('PLATOON_SENIOR', 'FORWARD'), 'ANO_REVIEW');
assert.equal(nextApplicationStatus('SENIOR', 'REJECT'), null, 'Initial reviewers cannot make final rejection decisions.');
assert.equal(nextApplicationStatus('PLATOON_SENIOR', 'RETURN'), null, 'Initial reviewers cannot make final return decisions.');
assert.equal(nextApplicationStatus('ADMIN_ANO', 'APPROVE'), 'ACTIVE');
assert.equal(nextApplicationStatus('ADMIN_ANO', 'REJECT'), 'REJECTED');
assert.equal(nextApplicationStatus('ADMIN_ANO', 'RETURN'), 'RETURNED');
assert.equal(nextApplicationStatus('CADET', 'APPROVE'), null);

console.log('Application review status-transition tests passed.');
