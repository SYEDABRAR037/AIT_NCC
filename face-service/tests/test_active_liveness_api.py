import os
import unittest
from unittest.mock import PropertyMock, patch

from fastapi.testclient import TestClient

from app.active_liveness import active_challenges
from app.gallery import galleries
from app.main import active_liveness_mode, app
from app.schemas import GalleryTemplate


LIVE_RESULT = {
    "embedding": [1.0] + [0.0] * 127,
    "quality": {"score": 0.9, "blurVariance": 50, "meanBrightness": 110, "backgroundBrightness": 120, "faceAreaRatio": 0.1},
    "pad": {"live": True, "score": 0.95, "modelVotes": [1, 1]},
    "face": {"width": 120, "height": 140, "detectorScore": 0.99, "centerXRatio": 0.5, "centerYRatio": 0.5},
    "pose": {"pose": "FRONT", "pose_yaw": 0.0, "pose_pitch": 0.5},
}


class ActiveLivenessApiTests(unittest.TestCase):
    def test_active_liveness_defaults_off_but_modes_remain_configurable(self):
        with patch.dict(os.environ, {"FACE_SERVICE_MODE": "local-volunteer"}, clear=True):
            self.assertEqual(active_liveness_mode(), "off")
        with patch.dict(os.environ, {"FACE_SERVICE_MODE": "local-volunteer", "ACTIVE_LIVENESS": "blink"}, clear=True):
            self.assertEqual(active_liveness_mode(), "blink")
        with patch.dict(os.environ, {"FACE_SERVICE_MODE": "local-volunteer", "ACTIVE_LIVENESS": "random"}, clear=True):
            self.assertEqual(active_liveness_mode(), "random")
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(active_liveness_mode(), "blink")

    def setUp(self):
        self.client = TestClient(app)
        self.session = "SYNTH-SESSION-ACTIVE"
        self.headers = {"x-service-secret": "synthetic-secret-only"}
        galleries.replace(self.session, [GalleryTemplate(cadet_id="SYNTH-CADET", embedding=LIVE_RESULT["embedding"])], 900)

    def tearDown(self):
        galleries.delete(self.session)
        active_challenges.delete_session(self.session)

    def test_challenge_prompts_and_returns_no_embedding(self):
        env = {"FACE_SERVICE_SECRET": "synthetic-secret-only", "BIOMETRICS_ENABLED": "true",
               "FACE_MODEL_ARTIFACTS_CLEARED": "true", "FACE_SERVICE_MODE": "local-volunteer", "ACTIVE_LIVENESS": "blink"}
        with patch.dict(os.environ, env, clear=True), patch("app.main.pipeline.load"), \
             patch("app.main.pipeline.process", return_value=LIVE_RESULT), \
             patch("app.main.blink_detector.eye_ratios", return_value=(0.30, 0.30)), \
             patch.object(type(apply_blink_detector()), "ready", new_callable=PropertyMock, return_value=True):
            response = self.client.post(f"/sessions/{self.session}/active-liveness/start", content=b"synthetic-frame", headers={**self.headers, "content-type": "image/jpeg"})
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["action"], "BLINK")
        self.assertEqual(body["windowMs"], 2000)
        self.assertNotIn("embedding", body)
        self.assertNotIn("matched_subject", body)

    def test_verify_rejects_missing_challenge_before_matching(self):
        env = {"FACE_SERVICE_SECRET": "synthetic-secret-only", "BIOMETRICS_ENABLED": "true",
               "FACE_MODEL_ARTIFACTS_CLEARED": "true", "FACE_SERVICE_MODE": "local-volunteer", "ACTIVE_LIVENESS": "blink"}
        with patch.dict(os.environ, env, clear=True), patch("app.main.pipeline.load"), \
             patch("app.main.pipeline.process", return_value=LIVE_RESULT), \
             patch.object(type(apply_blink_detector()), "ready", new_callable=PropertyMock, return_value=True):
            response = self.client.post(f"/sessions/{self.session}/verify", content=b"synthetic-frame", headers={**self.headers, "content-type": "image/jpeg"})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["detail"]["code"], "ACTIVE_CHALLENGE_REQUIRED")


def apply_blink_detector():
    from app.main import blink_detector
    return blink_detector


if __name__ == "__main__":
    unittest.main()
