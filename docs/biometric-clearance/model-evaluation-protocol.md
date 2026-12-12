# AIT NCC — Recognition and PAD Evaluation Protocol (Proposal)

**Status: PROPOSED — approval and numeric acceptance limits are PENDING.**
This document defines how to evaluate the existing FaceAPI 1:N + MiniFASNet PAD path. It does not claim that the models are accurate or cleared.

## 1. Preconditions

Do not run this protocol on real images until checkpoint rights, the 1:N notice, subject consent, privacy/legal review, security review and protocol approval are recorded. Use synthetic data for code-path tests. For a later evaluation, use adult volunteers who separately consent; do not use NCC cadet data in the initial pilot.

Freeze and record the exact FaceAPI package/model file hashes, PAD checkpoints/converted hashes, preprocessing, threshold, consensus behavior, operating system, CPU/GPU, camera model, resolution, lighting and code commit before collecting evaluation samples.

## 2. Recognition and identity decision

Use subject-disjoint partitions: enrollment/tuning subjects, development subjects for choosing a threshold, and a held-out evaluation set that is not used to tune or select the threshold. Enrollment and probe images must come from separate capture sessions. Avoid allowing adjacent frames of one recording to cross partitions.

The test population and size require privacy/ethics approval. Pre-register the sample size based on desired confidence-interval width and anticipated error rates; include enough independent subjects and capture sessions for stable subject-level estimates. Report uncertainty and per-subject/session distributions rather than only pooled accuracy. Do not invent a minimum number or acceptance rate here.

Report at least:
- Genuine identification rate and false rejection / false non-identification.
- Unknown-person false identification rate (FPIR) and false positive identification rate at the system threshold.
- Wrong-cadet false acceptance, ambiguous-match rejection and no-match outcomes.
- Per-frame and final 1:N decision outcomes, plus PAD veto outcomes.
- Confidence intervals computed with subject/session-clustered resampling or another pre-approved method.
- Missing-face, multiple-face, low-quality and service-error rates.
- Threshold and best-match ambiguity-margin selection method. Set it on the development set, freeze it, then evaluate once on held-out data. The historical 0.58 Euclidean distance cutoff is not an approved accuracy target.
- Recognition, PAD and complete scan-to-committed-attendance latency separately.

Test across separately recorded sessions, cameras, resolutions, indoor/outdoor locations, low/uneven/back lighting, normal parade lighting, face pose, glasses/head coverings where approved, and expected camera placement. If demographic subgroup analysis is necessary and lawful, obtain separate approval for collecting those attributes and report limitations. Do not infer sensitive attributes.

## 3. Presentation-attack detection

Evaluate the actual two-model MiniFASNet PAD path independently from recognition. Use a controlled and safety-reviewed attack protocol with attack instruments handled by the evaluator, not a cadet. Include at minimum:
- Printed photo attacks across print quality, size, angle and lighting.
- Screen replay attacks across phone/tablet/monitor types, brightness, refresh, motion and angle.
- Supported mask or 3D presentation attacks only if the model/pipeline and safety protocol cover them.
- Virtual-camera, prerecorded stream, camera-source injection and other digital presentation paths relevant to the deployment environment.
- Bona fide adult presentations across cameras, lighting and pose.

For each attack species and instrument, report APCER and confidence intervals; report BPCER on bona fide presentations; report ACER only as a supplement, never as a standalone assurance. Report attack-specific results, failures, missing outputs and uncertainty. The current SPOOF_SUSPECTED veto plus two matching PAD-passed observations is a software rule, not proof of effective liveness detection.

## 4. Attendance and operations

Using synthetic records and a disposable local PostgreSQL database, separately verify canonical writer behavior, transaction rollback, binding of the exact consent/enrollment/template fingerprint, revocation/re-enrollment races, session/lease checks and unique session/cadet duplicate prevention. These persistence tests do not evaluate recognition.

Measure camera start, model initialization (if separately cleared), roster preparation, each frame's detection/descriptor/PAD latency, matching, database transaction and end-to-end time from a stable presented face to committed confirmation. Report cold and warm startup, median, p95, failure/timeout rate, CPU, memory and thermal behavior on the intended laptop and camera. The approximately three-second goal is a target to measure, not a guaranteed or approved criterion.

Test camera switching, denial/retry, disconnection, session closure and scanner cleanup separately without biometric processing.

## 5. Approval of acceptance criteria

Before testing, the project owner, institutional privacy/technical authority and independent security/evaluation reviewer must approve:
- Error-rate and confidence-interval bounds for genuine users, unknown identities and each PAD attack class.
- Sample sizes, subgroup analysis and stopping rules.
- The operating threshold, ambiguity margin and any permitted retry behavior.
- Latency/reliability targets and intended hardware.
- What constitutes a failed pilot and how participants are notified.
- Whether results permit only a controlled research pilot or any operational use.

All numeric acceptance criteria and reviewer approvals remain **PENDING**. Do not lower thresholds or loosen PAD/consensus rules to make a test pass or meet latency.
