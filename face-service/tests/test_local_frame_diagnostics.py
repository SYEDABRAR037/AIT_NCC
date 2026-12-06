"""Synthetic contract coverage; no camera image or model inference is used."""
import asyncio
import unittest
from unittest.mock import patch

from starlette.requests import Request

from app import main


class LocalFrameDiagnosticsTests(unittest.TestCase):
    def test_allowlisted_frame_metrics_exclude_embedding_and_identity(self):
        result = {
            "face": {"detectorScore": 0.98, "width": 268, "height": 398, "centerXRatio": 0.5},
            "quality": {"blurVariance": 37.07, "score": 0.58, "meanBrightness": 45, "backgroundBrightness": 181},
            "pad": {"live": True, "score": 0.83},
            "embedding": [0.1] * 128,
            "cadet_id": "must-not-leak",
        }
        diagnostics = main._safe_frame_diagnostics(result, "CHALLENGE_FRAME", "WAITING_FOR_BLINK")
        self.assertEqual(diagnostics["verdict"], "CHALLENGE_FRAME")
        self.assertEqual(diagnostics["detection_score"], 0.98)
        self.assertEqual(diagnostics["face_width_px"], 268)
        self.assertEqual(diagnostics["blur_metric"], 37.07)
        self.assertEqual(diagnostics["liveness_score"], 0.83)
        self.assertEqual(diagnostics["blink_state"], "WAITING_FOR_BLINK")
        self.assertNotIn("embedding", diagnostics)
        self.assertNotIn("cadet_id", diagnostics)

    def test_enrollment_low_quality_response_is_specific_and_does_not_return_embedding(self):
        async def run():
            body = b"synthetic-jpeg-bytes"
            sent = False

            async def receive():
                nonlocal sent
                if sent:
                    return {"type": "http.request", "body": b"", "more_body": False}
                sent = True
                return {"type": "http.request", "body": body, "more_body": False}

            request = Request({"type": "http", "method": "POST", "headers": [(b"content-type", b"image/jpeg")]}, receive)
            synthetic_result = {
                "embedding": [0.0] * 128,
                "quality": {"score": 0.49, "blurVariance": 44, "meanBrightness": 80, "backgroundBrightness": 90, "faceAreaRatio": 0.08},
                "pad": {"live": True, "score": 0.91},
                "face": {"detectorScore": 0.99, "width": 180, "height": 220},
                "pose": {"pose": "FRONT", "pose_yaw": 0.0, "pose_pitch": 0.0},
            }
            with patch.object(main, "require_processing_ready"), patch.object(main.pipeline, "process", return_value=synthetic_result), patch.object(main, "enrollment_quality_min", return_value=0.50):
                response = await main.analyze_enrollment(request)
            self.assertEqual(response.verdict, "LOW_QUALITY")
            self.assertEqual(response.reason_code, "FACE_QUALITY_SCORE_LOW")
            self.assertIn("Re-enroll in better light", response.message)
            self.assertIsNone(response.embedding)
            self.assertEqual(response.quality_score, 0.49)

        asyncio.run(run())


if __name__ == "__main__":
    unittest.main()
