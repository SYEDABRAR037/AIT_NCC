"""Version identity for the pinned local SFace recognition and PAD stack."""

SFACE_PROVIDER_ID = "local-yunet-sface-minifasnet"
SFACE_MODEL_NAME = "opencv-yunet-sface-dual-minifasnet"
SFACE_MODEL_VERSION = "+".join((
    "yunet-2023mar-sha256-8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
    "sface-2021dec-sha256-0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79",
    "minifasnet-v2-sha256-a367b68e954984687a6c6949d082dbf723d9ec3ac87d66d8e63c86b59c311a51",
    "minifasnet-v1se-sha256-59bac461565dcbb3f147230ab25c4dd2f0fa994adf135a27fcece6108ffcce2d",
))
SFACE_DESCRIPTOR_FORMAT = "sface-float32-128-v1"

PINNED_ARTIFACTS = {
    "face_detection_yunet_2023mar.onnx": {
        "sha256": "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
        "revision": "opencv/opencv_zoo@48b10fa505aeb51fbd127fc60a5c660040e823b7",
    },
    "face_recognition_sface_2021dec.onnx": {
        "sha256": "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79",
        "revision": "opencv/opencv_zoo@48b10fa505aeb51fbd127fc60a5c660040e823b7",
    },
    "MiniFASNetV2.onnx": {
        "sha256": "a367b68e954984687a6c6949d082dbf723d9ec3ac87d66d8e63c86b59c311a51",
        "source_checkpoint": "2.7_80x80_MiniFASNetV2.pth",
        "source_checkpoint_sha256": "a5eb02e1843f19b5386b953cc4c9f011c3f985d0ee2bb9819eea9a142099bec0",
        "source_code_revision": "b6d5f04ad78778917853b25c778acef6d5626d15",
    },
    "MiniFASNetV1SE.onnx": {
        "sha256": "59bac461565dcbb3f147230ab25c4dd2f0fa994adf135a27fcece6108ffcce2d",
        "source_checkpoint": "4_0_0_80x80_MiniFASNetV1SE.pth",
        "source_checkpoint_sha256": "84ee1d37d96894d5e82de5a57df044ef80a58be2b218b5ed7cdfd875ec2f5990",
        "source_code_revision": "b6d5f04ad78778917853b25c778acef6d5626d15",
    },
}
