import assert from 'node:assert/strict';
import { activeLivenessFailureMessage, activeLivenessPrompt, attendanceConfirmation } from './activeLivenessUi.mjs';

assert.equal(activeLivenessPrompt('BLINK'), 'Blink once');
assert.match(activeLivenessPrompt('TURN_LEFT'), /left/i);
assert.match(activeLivenessPrompt('TURN_RIGHT'), /right/i);
assert.equal(activeLivenessPrompt('OFF'), '');
for (const code of ['BLINK_NOT_DETECTED', 'BLINK_TOO_EARLY', 'FACE_CHANGED_DURING_CHALLENGE', 'MULTIPLE_FACES', 'SPOOF_SUSPECTED', 'NOT_ENROLLED', 'ALREADY_MARKED']) {
  assert.ok(activeLivenessFailureMessage(code).length > 8, `${code} should have a plain-language message`);
}
assert.equal(attendanceConfirmation('MH24SDA100301', 'Synthetic Cadet'), 'MH24SDA100301 — Synthetic Cadet — Marked Present');
console.log('[PASS] Active liveness prompts, failure explanations and confirmation format.');
