import assert from 'assert';
import { buildPendingApplicationsWhere, reviewerCanAccessCadet } from '../services/reviewerScope';
import { resolvePlatoonSeniorScope } from '../services/cadetLifecycle.service';

const scope = { cadetId: 'cadet-1', seniorAssignments: ['cadet-1'], cadetPlatoon: 'Alpha', authorizedPlatoons: ['Alpha'] };
assert.strictEqual(reviewerCanAccessCadet({ ...scope, role: 'SENIOR' }), true);
assert.strictEqual(reviewerCanAccessCadet({ ...scope, role: 'SENIOR', seniorAssignments: [], authorizedPlatoons: ['Alpha'] }), true);
assert.strictEqual(reviewerCanAccessCadet({ ...scope, role: 'SENIOR', seniorAssignments: [], authorizedPlatoons: ['Bravo'] }), false);
assert.strictEqual(reviewerCanAccessCadet({ ...scope, role: 'PLATOON_SENIOR' }), true);
assert.strictEqual(reviewerCanAccessCadet({ ...scope, role: 'PLATOON_SENIOR', authorizedPlatoons: ['Bravo'] }), false);
assert.strictEqual(reviewerCanAccessCadet({ ...scope, role: 'CADET' }), false);
assert.strictEqual(reviewerCanAccessCadet({ ...scope, role: 'ADMIN_ANO', seniorAssignments: [], authorizedPlatoons: [] }), true);

const seniorQueue = buildPendingApplicationsWhere({ role: 'SENIOR', seniorPlatoon: 'Alpha' });
assert.deepStrictEqual(seniorQueue, {
  role: 'CADET',
  status: { in: ['UNDER_REVIEW', 'HOLD', 'RETURNED'] },
  OR: [{ requestedPlatoonName: 'Alpha' }],
}, 'Senior can see routed initial applications without a SeniorAssignment.');
const assignedCadetQueue = buildPendingApplicationsWhere({ role: 'SENIOR', seniorAssignments: ['cadet-1'], seniorPlatoon: 'Alpha' });
assert.deepStrictEqual(assignedCadetQueue.OR, [{ id: { in: ['cadet-1'] } }, { requestedPlatoonName: 'Alpha' }]);

const platoonSeniorQueue = buildPendingApplicationsWhere({ role: 'PLATOON_SENIOR', assignedPlatoons: ['Alpha'] });
assert.deepStrictEqual(platoonSeniorQueue.OR, [
  { requestedPlatoonName: { in: ['Alpha'] } },
  { requestedPlatoonName: null, platoonName: { in: ['Alpha'] } },
], 'Platoon Senior uses assigned scope and a null-only legacy fallback.');
assert.deepStrictEqual(
  buildPendingApplicationsWhere({ role: 'PLATOON_SENIOR', assignedPlatoons: [] }).OR,
  [{ id: { in: [] } }],
  'An unassigned Platoon Senior receives no application scope.',
);
const adminQueue = buildPendingApplicationsWhere({ role: 'ADMIN_ANO' });
assert.strictEqual(adminQueue.status, 'ANO_REVIEW', 'Admin/ANO sees applications forwarded to final review.');
assert.equal('OR' in adminQueue, false);

async function verifyPlatoonAssignments(): Promise<void> {
  const empty = await resolvePlatoonSeniorScope('unassigned-synthetic-ps', 'Alpha', {
    platoonSeniorAssignment: { findMany: async () => [] },
  } as any);
  assert.deepStrictEqual(empty, [], 'A profile value cannot grant a Platoon Senior scope.');
  const assigned = await resolvePlatoonSeniorScope('assigned-synthetic-ps', 'Other', {
    platoonSeniorAssignment: { findMany: async () => [{ platoon: { name: 'Alpha' } }, { platoon: { name: 'Bravo' } }] },
  } as any);
  assert.deepStrictEqual(assigned.sort(), ['Alpha', 'Bravo'], 'Only explicit database assignments establish scope.');
  console.log('Reviewer scope and application queue tests passed.');
}

void verifyPlatoonAssignments().catch((error) => { console.error(error); process.exitCode = 1; });
