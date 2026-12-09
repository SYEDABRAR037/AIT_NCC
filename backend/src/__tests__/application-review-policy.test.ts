import assert from 'node:assert/strict';
import { nextApplicationStatus } from '../services/applicationReviewPolicy.service';

assert.equal(nextApplicationStatus('SENIOR', 'REJECT'), null);
assert.equal(nextApplicationStatus('PLATOON_SENIOR', 'REJECT'), null);
assert.equal(nextApplicationStatus('SENIOR', 'APPROVE'), 'UNDER_REVIEW');
assert.equal(nextApplicationStatus('PLATOON_SENIOR', 'FORWARD'), 'ANO_REVIEW');
assert.equal(nextApplicationStatus('SENIOR', 'FORWARD'), 'UNDER_REVIEW');
assert.equal(nextApplicationStatus('SENIOR', 'RETURN'), 'RETURNED');
assert.equal(nextApplicationStatus('PLATOON_SENIOR', 'RETURN'), 'RETURNED');
assert.equal(nextApplicationStatus('SENIOR', 'HOLD'), 'RETURNED');
assert.equal(nextApplicationStatus('PLATOON_SENIOR', 'CORRECTION_REQUESTED'), 'RETURNED');
assert.equal(nextApplicationStatus('ADMIN_ANO', 'APPROVE'), 'ACTIVE');
assert.equal(nextApplicationStatus('ADMIN_ANO', 'REJECT'), 'REJECTED');
assert.equal(nextApplicationStatus('CADET', 'APPROVE'), null);

console.log('PASS: Senior forwards to Platoon Senior, Platoon Senior forwards to ANO, and only ANO/Admin makes final decisions.');
