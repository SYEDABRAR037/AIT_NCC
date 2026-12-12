import os
import unittest
import hashlib
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from fastapi.testclient import TestClient

from app import main
from app.config import (
    expected_backend_certificate_identity, inference_mode_configured, local_volunteer_mode,
    private_client_certificate_policy, private_hosted_mode,
)
from app.client_identity import is_authorized_backend_certificate
from app.main import app


PRIVATE_ENV = {
    "FACE_SERVICE_MODE": "private-hosted",
    "NODE_ENV": "production",
    "RENDER": "true",
    "RENDER_SERVICE_ID": "face-synthetic",
    "FACE_SERVICE_ID": "ncc-face-private",
    "FACE_SERVICE_EXPECTED_CLIENT_ID": "ncc-backend-api",
    "FACE_SERVICE_DEPLOYMENT_ENV": "staging",
    "FACE_SERVICE_CLIENT_CERT_SHA256": "a" * 64,
    "FACE_SERVICE_SECRET": "p" * 40,
    "BIOMETRICS_ENABLED": "false",
    "FACE_MODEL_ARTIFACTS_CLEARED": "false",
    "PAD_MODEL_ARTIFACTS_CLEARED": "false",
}


class PrivateHostedContractTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        self.auth = {
            "x-service-secret": PRIVATE_ENV["FACE_SERVICE_SECRET"],
            "x-service-client-id": PRIVATE_ENV["FACE_SERVICE_EXPECTED_CLIENT_ID"],
        }

    def test_private_mode_is_explicit_and_render_scoped(self):
        with patch.dict(os.environ, PRIVATE_ENV, clear=True):
            self.assertTrue(private_hosted_mode())
            self.assertTrue(inference_mode_configured())
            self.assertFalse(local_volunteer_mode())
        with patch.dict(os.environ, {**PRIVATE_ENV, "RENDER": "", "RENDER_SERVICE_ID": ""}, clear=True):
            self.assertFalse(private_hosted_mode())
            self.assertFalse(inference_mode_configured())

    def test_staging_and_production_peer_identities_are_distinct(self):
        with patch.dict(os.environ, {**PRIVATE_ENV, "FACE_SERVICE_DEPLOYMENT_ENV": "staging"}, clear=True):
            staging = expected_backend_certificate_identity()
        with patch.dict(os.environ, {**PRIVATE_ENV, "FACE_SERVICE_DEPLOYMENT_ENV": "production"}, clear=True):
            production = expected_backend_certificate_identity()
        self.assertEqual(staging, "spiffe://ait-ncc/backend/staging")
        self.assertEqual(production, "spiffe://ait-ncc/backend/production")
        self.assertNotEqual(staging, production)

    def test_peer_identity_uses_tls_certificate_san_and_fingerprint(self):
        der = b"synthetic test certificate DER"
        fingerprint = hashlib.sha256(der).hexdigest()
        trusted_staging = {"subjectAltName": (("URI", "spiffe://ait-ncc/backend/staging"),)}
        with patch.dict(os.environ, {**PRIVATE_ENV, "FACE_SERVICE_CLIENT_CERT_SHA256": fingerprint}, clear=True):
            self.assertTrue(is_authorized_backend_certificate(trusted_staging, der))
            wrong_identity = {"subjectAltName": (("URI", "spiffe://ait-ncc/backend/production"),)}
            self.assertFalse(is_authorized_backend_certificate(wrong_identity, der))
            self.assertFalse(is_authorized_backend_certificate(trusted_staging, b"retired certificate"))

    def test_client_certificate_rotation_has_bounded_overlap_then_retires_old_leaf(self):
        now = datetime.now(timezone.utc)
        current = "1" * 64
        next_value = "2" * 64
        overlap = (now + timedelta(hours=24)).isoformat()
        env = {**PRIVATE_ENV, "FACE_SERVICE_CLIENT_CERT_SHA256": current,
               "FACE_SERVICE_CLIENT_CERT_NEXT_SHA256": next_value,
               "FACE_SERVICE_CLIENT_CERT_ROTATION_OVERLAP_UNTIL": overlap}
        with patch.dict(os.environ, env, clear=True):
            self.assertEqual(private_client_certificate_policy(now)["fingerprints"], (current, next_value))
            self.assertEqual(private_client_certificate_policy(now + timedelta(hours=25))["fingerprints"], (next_value,))
            with self.assertRaisesRegex(RuntimeError, "ROTATION_WINDOW_TOO_LONG"):
                private_client_certificate_policy(now - timedelta(days=2))
        with patch.dict(os.environ, {**PRIVATE_ENV, "FACE_SERVICE_CLIENT_CERT_ROTATION_OVERLAP_UNTIL": "2030-01-01T00:00:00Z"}, clear=True):
            with self.assertRaisesRegex(RuntimeError, "ROTATION_CONFIG_INVALID"):
                private_client_certificate_policy(now)

    def test_authenticated_health_returns_minimal_identity_without_model_load(self):
        with patch.dict(os.environ, PRIVATE_ENV, clear=True), \
             patch.object(main.pipeline, "load", side_effect=AssertionError("health must not load models")), \
             patch.object(main.pipeline, "load_pad_models", side_effect=AssertionError("health must not load PAD")):
            response = self.client.get("/internal/health", headers=self.auth)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json(), {
                "status": "available",
                "contract_version": "sface-atomic-v1",
                "service_id": "ncc-face-private",
            })
            self.assertEqual(response.headers.get("x-face-service-id"), "ncc-face-private")

    def test_private_health_requires_secret_and_backend_identity(self):
        with patch.dict(os.environ, PRIVATE_ENV, clear=True):
            missing = self.client.get("/internal/health")
            wrong_secret = self.client.get("/internal/health", headers={**self.auth, "x-service-secret": "wrong"})
            wrong_identity = self.client.get("/internal/health", headers={**self.auth, "x-service-client-id": "other-backend"})
        self.assertEqual(missing.status_code, 401)
        self.assertEqual(missing.json()["detail"]["code"], "SERVICE_AUTH_REQUIRED")
        self.assertEqual(wrong_secret.status_code, 401)
        self.assertEqual(wrong_identity.status_code, 401)
        self.assertEqual(wrong_identity.json()["detail"]["code"], "SERVICE_IDENTITY_REQUIRED")

    def test_private_health_contract_is_not_publicly_exposed(self):
        with patch.dict(os.environ, PRIVATE_ENV, clear=True):
            response = self.client.get("/health")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"status": "disabled"})

    def test_closed_biometric_gates_block_atomic_inference_without_loading_models(self):
        payload = {"gallery": [{"cadet_id": "SYNTH-A", "embedding": [1.0] + [0.0] * 127}],
                   "frames": ["c3ludGhldGlj"] * 3}
        with patch.dict(os.environ, PRIVATE_ENV, clear=True), \
             patch.object(main.pipeline, "load", side_effect=AssertionError("closed gate must not load models")):
            response = self.client.post("/identify-roster", json=payload, headers=self.auth)
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["detail"]["code"], "BIOMETRICS_DISABLED")
        self.assertEqual(response.headers.get("x-face-service-id"), "ncc-face-private")

    def test_private_service_requires_long_secret_and_identity_configuration(self):
        with patch.dict(os.environ, {**PRIVATE_ENV, "FACE_SERVICE_SECRET": "short"}, clear=True):
            response = self.client.get("/internal/health", headers={"x-service-secret": "short", "x-service-client-id": "ncc-backend-api"})
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["detail"]["code"], "SERVICE_IDENTITY_NOT_CONFIGURED")


if __name__ == "__main__":
    unittest.main()
