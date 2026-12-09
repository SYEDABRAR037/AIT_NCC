import os
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.main import app

MODEL_DIR = Path(__file__).resolve().parents[1] / "models"
REQUIRED_MODEL_ARTIFACTS = (
    "face_detection_yunet_2023mar.onnx",
    "face_recognition_sface_2021dec.onnx",
    "MiniFASNetV2.onnx",
    "MiniFASNetV1SE.onnx",
    "download-manifest.json",
)
HAS_MODEL_ARTIFACTS = all((MODEL_DIR / name).is_file() for name in REQUIRED_MODEL_ARTIFACTS)


class FaceServiceSafetyContractTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)

    def test_health_is_disabled_without_activation_configuration(self) -> None:
        with patch.dict(os.environ, {}, clear=True):
            response = self.client.get("/health")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "disabled")
        self.assertFalse(response.json()["model_ready"])

    def test_processing_routes_require_service_secret(self) -> None:
        with patch.dict(os.environ, {}, clear=True):
            response = self.client.post("/enroll/analyze", content=b"synthetic", headers={"content-type": "image/jpeg"})
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["detail"]["code"], "SERVICE_AUTH_NOT_CONFIGURED")

    def test_bad_service_secret_is_rejected(self) -> None:
        with patch.dict(os.environ, {"FACE_SERVICE_SECRET": "test-secret"}, clear=True):
            response = self.client.post("/enroll/analyze", content=b"synthetic", headers={"content-type": "image/jpeg", "x-service-secret": "wrong"})
        self.assertEqual(response.status_code, 401)

    def test_correct_secret_still_fails_closed_when_disabled(self) -> None:
        with patch.dict(os.environ, {"FACE_SERVICE_SECRET": "test-secret", "BIOMETRICS_ENABLED": "false"}, clear=True):
            response = self.client.post("/enroll/analyze", content=b"synthetic", headers={"content-type": "image/jpeg", "x-service-secret": "test-secret"})
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["detail"]["code"], "BIOMETRICS_DISABLED")

    def test_enabled_flag_without_artifact_clearance_still_fails_closed(self) -> None:
        with patch.dict(os.environ, {"FACE_SERVICE_SECRET": "test-secret", "BIOMETRICS_ENABLED": "true", "FACE_SERVICE_MODE": "local-volunteer"}, clear=True):
            response = self.client.post("/enroll/analyze", content=b"synthetic", headers={"content-type": "image/jpeg", "x-service-secret": "test-secret"})
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["detail"]["code"], "MODEL_ARTIFACTS_NOT_CLEARED")

    def test_local_clearance_flags_reach_real_pipeline_and_reject_invalid_frame(self) -> None:
        with patch.dict(os.environ, {
            "FACE_SERVICE_SECRET": "test-secret",
            "BIOMETRICS_ENABLED": "true",
            "FACE_MODEL_ARTIFACTS_CLEARED": "true",
            "FACE_SERVICE_MODE": "local-volunteer",
        }, clear=True):
            response = self.client.post("/enroll/analyze", content=b"synthetic", headers={"content-type": "image/jpeg", "x-service-secret": "test-secret"})
        if HAS_MODEL_ARTIFACTS:
            self.assertEqual(response.status_code, 422)
            self.assertEqual(response.json()["detail"]["code"], "IMAGE_DECODE_FAILED")
        else:
            self.assertEqual(response.status_code, 503)
            self.assertEqual(response.json()["detail"]["code"], "MODEL_UNAVAILABLE")


if __name__ == "__main__":
    unittest.main()
