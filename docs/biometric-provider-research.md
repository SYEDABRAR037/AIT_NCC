# Biometric provider research and clearance register

**Decision: NOT CLEARED. Real enrollment and attendance stay disabled.**

## YuNet detector

The OpenCV Zoo model directory states that its files use MIT and describes the
`face_detection_yunet_2023mar.onnx` artifact. Detection does not establish
identity or liveness. Before including weights, pin the exact immutable Git/LFS
revision, independently calculate SHA-256, and retain training-data/source rights
evidence. No artifact was downloaded or hashed for this branch.

Source: https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet

## OpenCV SFace recognition

OpenCV Zoo's SFace directory provides an Apache-2.0 license for its model files,
but the exact 2021dec checkpoint's training-data provenance and upstream weight
authorization remain unresolved in the reviewed maintainer discussions. The
previous NCC clearance review classifies this checkpoint NO-GO. No artifact was
downloaded, added, or run.

Sources:

- https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface
- https://github.com/opencv/opencv_zoo/issues/318
- https://github.com/opencv/opencv_zoo/issues/313

## Silent-Face-Anti-Spoofing / MiniFASNet

The repository advertises Apache-2.0 for the repository and lists MiniFASNet
families, but the exact checkpoint weight rights, immutable hashes, training
data provenance, and NCC threat-model performance are not established. Its own
README notes RGB PAD behavior varies by camera and scene. A single-frame score
is not a guarantee against replay, masks, or advanced attacks. No checkpoint
was downloaded, converted, or run.

Sources:

- https://github.com/minivision-ai/Silent-Face-Anti-Spoofing
- https://github.com/minivision-ai/Silent-Face-Anti-Spoofing/issues/125

## Required clearance before real-person processing

1. Artifact-specific immutable revision, SHA-256, and written license coverage
   for model weights, not only source code.
2. Named training datasets and documented rights for the exact checkpoints.
3. Institutional privacy/legal review, including any minors and retention.
4. Independently reviewed PAD test protocol and measured APCER/BPCER for NCC's
   cameras, lighting, print, screen replay, video replay, and representative
   volunteers.
5. Recognition evaluation with consented participants and measured false
   acceptance/rejection rates, subgroup evaluation, calibrated thresholds, and
   latency/memory on target CPU devices.
6. Key management and incident/deletion procedures.
7. Formal unit/institutional authorization.

No provider or model is selected by this implementation. Model downloads are
not automated. `BIOMETRICS_ENABLED` stays false by default and production has no
activation path from this branch.
