import os
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from app import main
from app.main import app

class FaceServiceSafetyContractTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)

    def test_health_is_disabled_without_activation_configuration(self) -> None:
        with patch.dict(os.environ, {}, clear=True):
            response = self.client.get("/health")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "disabled")
        self.assertFalse(response.json()["model_ready"])
        self.assertEqual(response.json()["descriptor_format"], "sface-float32-128-v1")

    def test_processing_routes_require_service_secret(self) -> None:
        with patch.dict(os.environ, {}, clear=True):
            response = self.client.post("/enroll/analyze", content=b"synthetic", headers={"content-type": "image/jpeg"})
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["detail"]["code"], "SERVICE_AUTH_NOT_CONFIGURED")

    def test_bad_service_secret_is_rejected(self) -> None:
        with patch.dict(os.environ, {"FACE_SERVICE_SECRET": "test-secret"}, clear=True):
            response = self.client.post("/enroll/analyze", content=b"synthetic", headers={"content-type": "image/jpeg", "x-service-secret": "wrong"})
        self.assertEqual(response.status_code, 401)

    def test_pad_health_requires_service_authentication(self) -> None:
        with patch.dict(os.environ, {}, clear=True):
            response = self.client.get("/health/pad")
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["detail"]["code"], "SERVICE_AUTH_NOT_CONFIGURED")

    def test_pad_endpoint_fails_closed_without_pad_clearance(self) -> None:
        with patch.dict(os.environ, {
            "FACE_SERVICE_SECRET": "test-secret",
            "BIOMETRICS_ENABLED": "true",
            "FACE_SERVICE_MODE": "local-volunteer",
        }, clear=True), patch.object(main.pipeline, "load_pad_models", side_effect=AssertionError("uncleared PAD must not initialize")):
            response = self.client.post("/pad/analyze", content=b"synthetic", headers={
                "content-type": "image/jpeg", "x-service-secret": "test-secret", "x-face-box": "1,1,100,100",
            })
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["detail"]["code"], "PAD_ARTIFACTS_NOT_CLEARED")

    def test_pad_body_limit_rejects_oversize_before_json_or_model_processing(self) -> None:
        body = b"x" * (2 * 1024 * 1024 + 1)
        response = self.client.post("/pad/analyze", content=body, headers={
            "content-type": "image/jpeg", "x-service-secret": "test-secret", "x-face-box": "1,1,100,100",
        })
        self.assertEqual(response.status_code, 413)
        self.assertEqual(response.json()["detail"]["code"], "REQUEST_BODY_TOO_LARGE")

    def test_atomic_roster_body_limit_rejects_oversize_before_json_or_model_processing(self) -> None:
        body = b"x" * (main.MAX_ROSTER_SCAN_BODY_BYTES + 1)
        response = self.client.post("/identify-roster", content=body, headers={
            "content-type": "image/jpeg", "x-service-secret": "test-secret",
        })
        self.assertEqual(response.status_code, 413)
        self.assertEqual(response.json()["detail"]["code"], "REQUEST_BODY_TOO_LARGE")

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

    def test_recognition_route_requires_separate_pad_clearance_without_loading_models(self) -> None:
        with patch.dict(os.environ, {
            "FACE_SERVICE_SECRET": "test-secret",
            "BIOMETRICS_ENABLED": "true",
            "FACE_MODEL_ARTIFACTS_CLEARED": "true",
            "FACE_SERVICE_MODE": "local-volunteer",
        }, clear=True), patch.object(main.pipeline, "load", side_effect=AssertionError("uncleared PAD must not initialize recognition")):
            response = self.client.post("/enroll/analyze", content=b"synthetic", headers={"content-type": "image/jpeg", "x-service-secret": "test-secret"})
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["detail"]["code"], "PAD_ARTIFACTS_NOT_CLEARED")


if __name__ == "__main__":
    unittest.main()
