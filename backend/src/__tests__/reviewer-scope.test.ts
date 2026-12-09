import './test-isolation-guard';
import assert from 'node:assert/strict';
import { reviewerCanAccessCadet } from '../services/reviewerScope';
import { resolvePlatoonSeniorScope } from '../services/cadetLifecycle.service';

const scope = { cadetId: 'cadet-1', seniorAssignments: ['cadet-1'], cadetPlatoon: 'Alpha', authorizedPlatoons: ['Alpha'] };
assert.equal(reviewerCanAccessCadet({ ...scope, role: 'SENIOR' }), true);
assert.equal(reviewerCanAccessCadet({ ...scope, role: 'SENIOR', seniorAssignments: [] }), true);
assert.equal(reviewerCanAccessCadet({ ...scope, role: 'SENIOR', seniorAssignments: [], authorizedPlatoons: ['Bravo'] }), false);
assert.equal(reviewerCanAccessCadet({ ...scope, role: 'PLATOON_SENIOR' }), true);
assert.equal(reviewerCanAccessCadet({ ...scope, role: 'PLATOON_SENIOR', authorizedPlatoons: ['Bravo'] }), false);
assert.equal(reviewerCanAccessCadet({ ...scope, role: 'CADET' }), false);
assert.equal(reviewerCanAccessCadet({ ...scope, role: 'ADMIN_ANO', authorizedPlatoons: [] }), true);

async function verifyPlatoonAssignments(): Promise<void> {
  const empty = await resolvePlatoonSeniorScope('unassigned-synthetic-ps', 'Alpha', {
    platoonSeniorAssignment: { findMany: async () => [] },
  } as any);
  assert.deepEqual(empty, [], 'A profile value alone does not create Platoon Senior scope.');
  const assigned = await resolvePlatoonSeniorScope('assigned-ps', 'Other', {
    platoonSeniorAssignment: { findMany: async () => [{ platoon: { name: 'Alpha' } }, { platoon: { name: 'Bravo' } }] },
  } as any);
  assert.deepEqual(assigned.sort(), ['Alpha', 'Bravo']);
  console.log('Reviewer scope tests passed, including fail-closed Platoon Senior assignment resolution.');
}

void verifyPlatoonAssignments().catch((error) => { console.error(error); process.exitCode = 1; });
