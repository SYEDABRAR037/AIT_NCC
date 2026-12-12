# AIT NCC — Model Provenance and Rights Register

**Review/access date:** 11 December 2026
**Use status for every listed checkpoint: PENDING; real inference remains blocked.**
A source-code license, public URL, downloaded file, or SHA-256 is not by itself evidence of weight ownership, training-data rights, consent, accuracy, or permission for this institutional use.

## FaceAPI assets used by the current 1:N software path

The backend pins @vladmandic/face-api@1.7.15 and names its provider local-faceapi-minifasnet. It calls the Node FaceAPI build with TinyFaceDetector, the tiny 68-point landmark net and FaceRecognitionNet. Recognition produces a 128-float FaceAPI descriptor, persisted as face-api-float32-128-v1. This is not SFace and must not be compared with SFace descriptors.

All six files below are present under frontend/public/models/. The same names and expected SHA-256 values are pinned in backend/src/services/faceApiRecognition.service.ts; its default runtime location is the model/ directory inside the installed FaceAPI package. Hashes identify the local files only; they do not confer rights.

| Component / exact file | SHA-256 | Local status | Upstream/provenance evidence | Rights decision |
|---|---|---|---|---|
| TinyFaceDetector manifest tiny_face_detector_model-weights_manifest.json | 5d1af4849ac48d5b985f4a9b16010c512353ddd6fcc63d50fd0bc9e9e64296e5 | Present | Bundled in npm @vladmandic/face-api@1.7.15; upstream tutorial describes a Tiny Face Detector and points to WIDER FACE / the yeephycho/tensorflow-face-detection source. No model-file revision is recorded in this project's lockfile. | **PENDING** separate weight rights and exact training-run/data chain. |
| TinyFaceDetector shard tiny_face_detector_model.bin | b7503ce7df31039b1c43316a9b865cab6a70dd748cc602d3fa28b551503c3871 | Present | Same as above. | **PENDING**. |
| Tiny landmark manifest face_landmark_68_tiny_model-weights_manifest.json | 9a1a5dd19fd814fd5095c3cb58f8e0d3193b8c5b9a6715b30a69d559aea31ad4 | Present | Bundled in the same npm artifact. The upstream maintainer discussion mentions iBUG facial-point annotations for the original project, but does not map an exact dataset version/split or rights chain to this exact checkpoint. | **PENDING**. |
| Tiny landmark shard face_landmark_68_tiny_model.bin | b98e9f2f7da76f8a6dda9741a36ed485b224b889d552de2b2c1bb16217f67bfc | Present | Same as above. | **PENDING**. |
| FaceRecognitionNet manifest face_recognition_model-weights_manifest.json | cbaffa501b0b9275a12b63357a6843e7e30c054e1c9151e1a5f879b26e32986b | Present | Upstream README says the recognition weights were trained by davisking and reports LFW benchmark performance. That benchmark statement does not establish the exact training dataset versions/splits, data permissions, or a mapping from the training run to this package artifact. | **PENDING**. |
| FaceRecognitionNet shard face_recognition_model.bin | b413e420d6840b2775fba32008db6f3cddb07d485967fb42cfcf379c16a8c589 | Present | Same as above. | **PENDING**. |

Package provenance: npm reports package version 1.7.15, tarball https://registry.npmjs.org/@vladmandic/face-api/-/face-api-1.7.15.tgz, integrity sha512-WDMmK3CfNLo8jylWqMoQgf4nIst3M0fzx1dnac96wv/dvMTN4DxC/Pq1DGtduDk1lktCamQ3MIDXFnvrdHTXDw==. Registry metadata did not provide a gitHead, so the exact source commit for this published package/model set is **PENDING**. The repository's software LICENSE is MIT; it does not by itself establish the weights' or training datasets' licenses. Ask the package maintainer and original model/checkpoint authors for exact weight license, training provenance, downstream institutional-use permission, local storage/deployment rights and redistribution limits.

## MiniFASNet PAD assets present locally

The current local face service uses the two ONNX files only for server-side PAD. The FaceAPI roster route sends each frame and its server-derived FaceAPI face box to the PAD-only API. PAD does not identify a person. These are local files listed in face-service/models/download-manifest.json; they were not downloaded or executed as part of this task.

| Checkpoint / artifact | Exact pinned source | SHA-256 | Architecture / input and role | Rights status |
|---|---|---|---|---|
| 2.7_80x80_MiniFASNetV2.pth | minivision-ai/Silent-Face-Anti-Spoofing@b6d5f04ad78778917853b25c778acef6d5626d15, resources/anti_spoof_models/2.7_80x80_MiniFASNetV2.pth | a5eb02e1843f19b5386b953cc4c9f011c3f985d0ee2bb9819eea9a142099bec0 | MiniFASNetV2, 80×80 patch at scale 2.7; checkpoint source for ONNX conversion. | **PENDING** exact pretrained-weight ownership/license and dataset rights. |
| MiniFASNetV2.onnx | Converted locally from the above checkpoint; Torch 2.2.2, ONNX opset 12, eval mode; float32 BGR CHW values [0,255] per local manifest. | a367b68e954984687a6c6949d082dbf723d9ec3ac87d66d8e63c86b59c311a51 | PAD classifier; not a recognition embedding. | **PENDING**, same unresolved rights as source checkpoint plus conversion redistribution rights. |
| 4_0_0_80x80_MiniFASNetV1SE.pth | Same pinned repository/revision, resources/anti_spoof_models/4_0_0_80x80_MiniFASNetV1SE.pth | 84ee1d37d96894d5e82de5a57df044ef80a58be2b218b5ed7cdfd875ec2f5990 | MiniFASNetV1SE, 80×80 patch at scale 4.0; checkpoint source for ONNX conversion. | **PENDING** exact pretrained-weight ownership/license and dataset rights. |
| MiniFASNetV1SE.onnx | Converted locally from the above checkpoint; same conversion pipeline and input convention. | 59bac461565dcbb3f147230ab25c4dd2f0fa994adf135a27fcece6108ffcce2d | Second PAD model; agreement is required by current code. | **PENDING**, same unresolved rights as source checkpoint plus conversion redistribution rights. |

The upstream repository is marked Apache-2.0 and publishes a model/training implementation, but the exact checkpoint files do not carry a separately verified grant in this project. Its README describes its dataset folder and training process but does not identify the source dataset names, licenses, consent provenance or exact checkpoint training records. The owner must not infer that the repository's code license resolves checkpoint or dataset rights.

## Not part of the selected FaceAPI 1:N recognizer

The face-service also contains code paths for YuNet/SFace, but the active FaceAPI 1:N controller calls describeFaceApiFrame() for FaceAPI detection/descriptor creation and calls the PAD-only method for MiniFASNet. YuNet/SFace are not substitutes and their descriptors are not compatible. Do not change the 1:N provider to SFace 1:1.

## Primary source links (accessed 11 December 2026)

- [@vladmandic/face-api 1.7.15 npm artifact](https://registry.npmjs.org/@vladmandic/face-api/-/face-api-1.7.15.tgz) and [npm metadata](https://registry.npmjs.org/@vladmandic%2fface-api/1.7.15).
- [FaceAPI upstream MIT software license](https://github.com/vladmandic/face-api/blob/master/LICENSE), [README](https://github.com/vladmandic/face-api/blob/master/README.md), [tutorial](https://github.com/vladmandic/face-api/blob/master/TUTORIAL.md), and [maintainer training-data discussion](https://github.com/vladmandic/face-api/discussions/137).
- [Original face-api.js recognition-model description](https://github.com/justadudewhohacks/face-api.js/blob/master/README.md) and [WIDER FACE dataset page](https://shuoyang1213.me/WIDERFace/).
- [Pinned MiniVision English README](https://github.com/minivision-ai/Silent-Face-Anti-Spoofing/blob/b6d5f04ad78778917853b25c778acef6d5626d15/README_EN.md), [pinned repository license](https://github.com/minivision-ai/Silent-Face-Anti-Spoofing/blob/b6d5f04ad78778917853b25c778acef6d5626d15/LICENSE), and [maintainer dataset question](https://github.com/minivision-ai/Silent-Face-Anti-Spoofing/issues/125).

## Clearance inquiries still required

For each FaceAPI artifact, ask the package maintainer and original checkpoint author to identify the exact training run, all datasets and versions/splits, dataset terms/consent, artifact-level weight license, and whether local noncommercial institutional attendance inference, encrypted template storage, self-hosting, modification/conversion and any redistribution are permitted.

For each MiniFASNet checkpoint, ask MiniVision separately for the checkpoint owner, exact training datasets and provenance, weight license (not only the repo source license), participant consent/data terms, local institutional attendance PAD use, conversion/storage/deployment and redistribution rights, and required attribution. No maintainer response or approval is asserted here.
