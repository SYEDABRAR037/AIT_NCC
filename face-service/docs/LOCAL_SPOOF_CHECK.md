# Local volunteer spoof and scanner check

This is a supervised local engineering check, not a PAD certification or an
accuracy claim. Use only your own images or explicitly consenting volunteers.
Do not use cadet records or capture anyone without consent. Never use real
biometric data in automated tests.

## Scenarios and expected result

| Trial | Expected behavior |
|---|---|
| Consenting volunteer live in good light | May match only after image quality, both PAD models, roster matching, and majority frame confirmation pass. |
| Printed photo of an enrolled volunteer | Must not reach `MATCH`; `SPOOF_SUSPECTED` / liveness failure or `NO_MATCH` is acceptable. Any `MATCH` is a blocker: stop local biometric testing, preserve only the non-identifying metrics, and report the event. |
| Phone screen displaying an enrolled volunteer photo | Must not reach `MATCH`; any `MATCH` is a blocker. |
| Replayed video of an enrolled volunteer | Must not reach `MATCH`; any `MATCH` is a blocker. |
| Second person enters the frame | `MULTIPLE_FACES`/no match; no attendance write. |
| Unenrolled consenting volunteer | `NO_MATCH`; no attendance write. |
| Repeat scan after attendance was marked | `ALREADY_MARKED`; no duplicate record. |

For each trial, write down the displayed verdict and whether attendance changed.
Never lower thresholds to make a spoof pass or to force an acceptance. A
rejected genuine volunteer is a false reject to investigate, not a reason to
weaken the fail-closed behavior.

## Thresholds

Set matching values in ignored local environment files and restart the relevant
process. Keep the frontend and backend `SCAN_CONFIRM_FRAMES` values identical.

* `LIVENESS_MIN` (0..1): minimum averaged MiniFASNet live-class score. Larger
  values are stricter and may increase false rejects. Both model class votes
  must still be live.
* `MATCH_MIN` (0..1): minimum cosine similarity to the best gallery identity.
  Larger values reject more uncertain matches.
* `MARGIN_MIN` (0..1): minimum separation between best and second-best score.
  Larger values reject ambiguous identities.
* `MIN_FACE_PX` (40..512): minimum shorter face-box dimension. Larger values
  require the volunteer to stand closer to the camera.
* `SCAN_CONFIRM_FRAMES` (odd 3..9): number of separately captured frames;
  a strict majority must match one same identity. More frames increase latency.

Change one threshold at a time, maintain a written value/result log, and compare
false accepts as well as false rejects. Do not use a small volunteer set to
claim production accuracy.
