import './test-isolation-guard';
import assert from 'node:assert/strict';
import { selectLocalSyntheticCadetCleanupTargets } from '../scripts/cleanup-local-synthetic-biometric-templates';

const candidates = [
  { id: 'cadet-1', role: 'CADET', email: 'cadet1@ncc.local.test' },
  { id: 'cadet-2', role: 'CADET', email: 'CADET2@NCC.LOCAL.TEST' },
  { id: 'senior', role: 'SENIOR', email: 'senior@ncc.local.test' },
  { id: 'other-domain', role: 'CADET', email: 'cadet@example.test' },
  { id: 'suffix-lookalike', role: 'CADET', email: 'cadet@ncc.local.test.attacker.invalid' },
];

assert.deepEqual(
  selectLocalSyntheticCadetCleanupTargets(candidates).map((row) => row.id),
  ['cadet-1', 'cadet-2'],
  'cleanup selection is limited to CADET accounts ending in the synthetic local domain',
);
console.log('[PASS] Local biometric cleanup selector is restricted to @ncc.local.test CADET accounts.');
