import assert from 'node:assert/strict';
import { nextApplicationStatus } from '../services/applicationReviewPolicy.service';

assert.equal(nextApplicationStatus('SENIOR', 'APPROVE'), 'ANO_REVIEW');
assert.equal(nextApplicationStatus('PLATOON_SENIOR', 'APPROVE'), 'ANO_REVIEW');
assert.equal(nextApplicationStatus('SENIOR', 'REJECT'), 'ANO_REVIEW');
assert.equal(nextApplicationStatus('ADMIN_ANO', 'APPROVE'), 'ACTIVE');
assert.equal(nextApplicationStatus('ADMIN_ANO', 'REJECT'), 'REJECTED');
assert.equal(nextApplicationStatus('CADET', 'APPROVE'), null);

console.log('Application review status-transition tests passed.');
