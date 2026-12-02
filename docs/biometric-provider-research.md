# Biometric provider research and clearance register

**Production decision: NOT CLEARED.** The pipeline is implemented for explicit
local volunteer testing only. Production remains disabled and has no supported
activation path.

## Project owner decision (local use only)

> I accept responsibility for using YuNet, SFace and Silent-Face MiniFASNet
> weights for LOCAL DEVELOPMENT AND VOLUNTEER TESTING ONLY. Record the licence
> evidence you find and list any unresolved training-data provenance as a
> documented risk. Unresolved provenance is NOT a reason to skip
> implementation. It only gates PRODUCTION activation, which stays off and is
> a later decision.
>
> — Project owner, Syed Abrar Ahmed, 2026-12-02

This decision authorizes the local-only engineering path. It is not individual
cadet consent, guardian consent, institutional authorization, or permission to
use actual cadet records. Testing must use synthetic data or separately
consenting volunteers.

## YuNet detector

The OpenCV Zoo model directory states that its files use MIT and describes the
`face_detection_yunet_2023mar.onnx` artifact. Detection does not establish
identity or liveness. The implementation pins an immutable Git/LFS revision
and independently verifies SHA-256 before use. Training-data and source-rights
provenance remain unresolved for production.

Source: https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet

## OpenCV SFace recognition

OpenCV Zoo's SFace directory states Apache-2.0 for files in that model
directory. Its README describes a MobileFaceNet trained with SFace loss and
credits conversion from the original SFace codebase. The named training data
and dataset rights for this exact checkpoint are not established in the model
README. Owner acceptance permits the pinned checkpoint for local volunteer
testing only. Production remains blocked pending training-data and rights
evidence.

Sources:

- https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface
- https://github.com/opencv/opencv_zoo/issues/318
- https://github.com/opencv/opencv_zoo/issues/313

## Silent-Face-Anti-Spoofing / MiniFASNet

The upstream repository contains an Apache-2.0 LICENSE and its README describes
the released MiniFASNetV2 and MiniFASNetV1SE models. The exact checkpoint
training-data provenance is still not established. Its README says RGB PAD
robustness depends on camera and scene; it reports its own device results but
those do not establish NCC error rates. A passive score is not a guarantee
against replay, masks, or advanced attacks. Owner acceptance permits the
identified pinned checkpoints only for local volunteer testing.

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

## Pinned local artifacts

`face-service/scripts/download_models.py` pins immutable upstream commits,
downloads the four artifacts below into the ignored `face-service/models/`
directory, and fails on a SHA-256 mismatch. The downloaded artifacts are not
tracked by Git. The Anti-Spoofing PyTorch checkpoints are converted locally by
`scripts/convert_antispoof_to_onnx.py`; the resulting ONNX hashes are written to
the local model manifest.

| Artifact | Upstream revision | SHA-256 | License evidence |
|---|---|---|---|
| YuNet `face_detection_yunet_2023mar.onnx` | OpenCV Zoo `48b10fa505aeb51fbd127fc60a5c660040e823b7` | `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4` | Model directory says MIT |
| SFace `face_recognition_sface_2021dec.onnx` | OpenCV Zoo `48b10fa505aeb51fbd127fc60a5c660040e823b7` | `0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79` | Model directory says Apache-2.0 |
| MiniFASNetV2 `2.7_80x80_MiniFASNetV2.pth` | MiniVision `b6d5f04ad78778917853b25c778acef6d5626d15` | `a5eb02e1843f19b5386b953cc4c9f011c3f985d0ee2bb9819eea9a142099bec0` | Repository Apache-2.0; dataset provenance unresolved |
| MiniFASNetV1SE `4_0_0_80x80_MiniFASNetV1SE.pth` | MiniVision `b6d5f04ad78778917853b25c778acef6d5626d15` | `84ee1d37d96894d5e82de5a57df044ef80a58be2b218b5ed7cdfd875ec2f5990` | Repository Apache-2.0; dataset provenance unresolved |
| Converted `MiniFASNetV2.onnx` | Locally exported from pinned MiniVision source/checkpoint; opset 12 | `a367b68e954984687a6c6949d082dbf723d9ec3ac87d66d8e63c86b59c311a51` | Derived local-only artifact; rights evidence follows source checkpoint |
| Converted `MiniFASNetV1SE.onnx` | Locally exported from pinned MiniVision source/checkpoint; opset 12 | `59bac461565dcbb3f147230ab25c4dd2f0fa994adf135a27fcece6108ffcce2d` | Derived local-only artifact; rights evidence follows source checkpoint |

The exact Model Zoo source and licenses are listed in the OpenCV [YuNet
directory](https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_detection_yunet)
and [SFace directory](https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_recognition_sface).
MiniVision source: [repository](https://github.com/minivision-ai/Silent-Face-Anti-Spoofing/tree/b6d5f04ad78778917853b25c778acef6d5626d15).

The MiniVision reference `test.py` assigns class index **1** to “Real Face”.
Its inference path decodes with OpenCV (BGR), expands the detector box using the
scale in each filename (2.7 and 4.0), resizes to 80×80, converts HWC BGR to CHW
float without dividing by 255, and applies softmax. The exporter and inference
tests preserve those choices. The reference README itself cautions that RGB
passive PAD varies by camera/scene. For 80×80 inputs, upstream
`utility.get_kernel(80, 80)` gives `(5, 5)`; the converter passes it explicitly
because the Python model constructor default is `(7, 7)`. Converted-model hashes
are written to the ignored local model manifest; model binaries are not tracked.

The local runtime requires `BIOMETRICS_ENABLED=true`,
`FACE_MODEL_ARTIFACTS_CLEARED=true`, and `FACE_SERVICE_MODE=local-volunteer`;
the service also refuses hosted runtime markers. All tracked examples keep
`BIOMETRICS_ENABLED=false`. The Node backend independently refuses this local
mode on hosted/production runtimes. These switches are convenience safety
gates, not institution/security clearance.

### Production blocker / documented risk

Unresolved training dataset names and rights for the SFace and MiniFASNet
checkpoints remain a production blocker. The MiniVision README explicitly
states PAD experience varies with camera and scene. No threshold has been
calibrated against NCC devices or population. Production requires dataset-rights
evidence, legal/privacy review, volunteer evaluation with APCER/BPCER and
false-match rates, subgroup/error analysis, key-management review, and separate
institutional authorization. Model outputs must never be described as
universal liveness proof.
