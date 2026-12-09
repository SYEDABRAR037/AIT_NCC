"""Artifact smoke tests use synthetic pixels only; they do not test accuracy."""
import unittest
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort


MODEL_DIR = Path(__file__).resolve().parents[1] / "models"
REQUIRED = [
    "face_detection_yunet_2023mar.onnx",
    "face_recognition_sface_2021dec.onnx",
    "MiniFASNetV2.onnx",
    "MiniFASNetV1SE.onnx",
    "download-manifest.json",
]
HAS_MODELS = all((MODEL_DIR / name).is_file() for name in REQUIRED)


@unittest.skipUnless(HAS_MODELS, "SKIP: run scripts/download_models.py and scripts/convert_antispoof_to_onnx.py to enable local model smoke test")
class RealModelSmokeTests(unittest.TestCase):
    def test_cpu_models_load_and_accept_synthetic_arrays(self) -> None:
        yunet = cv2.FaceDetectorYN_create(str(MODEL_DIR / REQUIRED[0]), "", (320, 240), 0.8, 0.3, 5000)
        _, detections = yunet.detect(np.zeros((240, 320, 3), dtype=np.uint8))
        self.assertTrue(detections is None or len(detections) == 0)

        recognizer = cv2.FaceRecognizerSF_create(str(MODEL_DIR / REQUIRED[1]), "")
        feature = recognizer.feature(np.full((112, 112, 3), 127, dtype=np.uint8))
        self.assertEqual(int(np.asarray(feature).size), 128)

        for model_name in ("MiniFASNetV2.onnx", "MiniFASNetV1SE.onnx"):
            session = ort.InferenceSession(str(MODEL_DIR / model_name), providers=["CPUExecutionProvider"])
            input_name = session.get_inputs()[0].name
            logits = session.run(None, {input_name: np.zeros((1, 3, 80, 80), dtype=np.float32)})[0]
            self.assertEqual(tuple(logits.shape), (1, 3))
            self.assertTrue(np.isfinite(logits).all())


if __name__ == "__main__":
    unittest.main()
