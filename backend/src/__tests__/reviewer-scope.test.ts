import assert from 'assert';
import { reviewerCanAccessCadet } from '../services/reviewerScope';
import { resolvePlatoonSeniorScope } from '../services/cadetLifecycle.service';

const scope = { cadetId: 'cadet-1', seniorAssignments: ['cadet-1'], cadetPlatoon: 'Alpha', authorizedPlatoons: ['Alpha'] };
assert.strictEqual(reviewerCanAccessCadet({ ...scope, role: 'SENIOR' }), true);
assert.strictEqual(reviewerCanAccessCadet({ ...scope, role: 'SENIOR', seniorAssignments: [] }), true, 'Senior can review a requested platoon within their official platoon scope');
assert.strictEqual(reviewerCanAccessCadet({ ...scope, role: 'SENIOR', seniorAssignments: [], authorizedPlatoons: ['Bravo'] }), false, 'Senior cannot review another platoon');
assert.strictEqual(reviewerCanAccessCadet({ ...scope, role: 'PLATOON_SENIOR' }), true);
assert.strictEqual(reviewerCanAccessCadet({ ...scope, role: 'PLATOON_SENIOR', authorizedPlatoons: ['Bravo'] }), false);
assert.strictEqual(reviewerCanAccessCadet({ ...scope, role: 'CADET' }), false);
assert.strictEqual(reviewerCanAccessCadet({ ...scope, role: 'ADMIN_ANO', seniorAssignments: [], authorizedPlatoons: [] }), true);

async function verifyPlatoonAssignments(): Promise<void> {
  const empty = await resolvePlatoonSeniorScope('unassigned-synthetic-ps', 'Alpha', {
    platoonSeniorAssignment: { findMany: async () => [] },
  } as any);
  assert.deepEqual(empty, [], 'A profile fallback does not grant a Platoon Senior data scope.');
  const assigned = await resolvePlatoonSeniorScope('assigned-synthetic-ps', 'Other', {
    platoonSeniorAssignment: { findMany: async () => [{ platoon: { name: 'Alpha' } }, { platoon: { name: 'Bravo' } }] },
  } as any);
  assert.deepEqual(assigned.sort(), ['Alpha', 'Bravo'], 'Only current database assignments establish Platoon Senior scope.');
  console.log('Reviewer scope tests passed, including fail-closed Platoon Senior assignment resolution.');
}

void verifyPlatoonAssignments().catch((error) => { console.error(error); process.exitCode = 1; });
