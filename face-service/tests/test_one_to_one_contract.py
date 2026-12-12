import base64
import json
import os
from pathlib import Path
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from app import main
from app.config import local_volunteer_mode
from app.face_pipeline import FacePipelineError


class OneToOneContractTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(main.app)
        self.template = [1.0] + [0.0] * 127
        self.frames = [base64.b64encode(f"synthetic-{i}".encode()).decode() for i in range(3)]
        self.payload = {"template": self.template, "frames": self.frames}
        self.env = patch.dict(os.environ, {
            "FACE_SERVICE_SECRET": "test-service-secret",
            "BIOMETRICS_ENABLED": "true",
            "FACE_MODEL_ARTIFACTS_CLEARED": "true",
            "FACE_SERVICE_MODE": "local-volunteer",
            "MATCH_MIN": "0.45",
        }, clear=True)
        self.env.start()
        self.ready = patch.object(main, "require_processing_ready")
        self.ready.start()

    def tearDown(self):
        self.ready.stop()
        self.env.stop()

    def post(self, payload=None):
        return self.client.post("/verify-1-to-1", json=payload or self.payload, headers={"x-service-secret": "test-service-secret"})

    def test_three_frames_are_independently_compared_to_one_template_without_gallery(self):
        processed = {"embedding": self.template, "pad": {"live": True, "score": .9}, "quality": {"score": .8}}
        with patch.object(main.pipeline, "process", side_effect=[processed, processed, processed]) as run, \
             patch.object(main, "_cosine", wraps=main._cosine) as compare, \
             patch.object(main, "score_embedding_against_gallery", side_effect=AssertionError("roster gallery access forbidden")):
            response = self.post()
        self.assertEqual(response.status_code, 200)
        self.assertEqual([x["verdict"] for x in response.json()["results"]], ["MATCH"] * 3)
        self.assertEqual(run.call_count, 3)
        self.assertEqual(run.call_args_list, [unittest.mock.call(base64.b64decode(frame)) for frame in self.frames])
        self.assertEqual(compare.call_count, 4)  # one template validity check and one comparison per frame
        self.assertEqual(compare.call_args_list[0].args, (self.template, self.template))
        self.assertTrue(all(call.args[1] == self.template for call in compare.call_args_list[1:]))
        self.assertTrue(all(row["pad_passed"] is True for row in response.json()["results"]))
        self.assertNotIn("matched_subject", response.json())
        self.assertFalse(hasattr(main, "galleries"), "no process-global gallery store exists")

    def test_bad_template_dimensions_nonfinite_and_malformed_values_rejected(self):
        for template in ([1.0] * 127, [1.0] * 129):
            response = self.post({"template": template, "frames": self.frames})
            self.assertEqual(response.status_code, 422)
        for non_finite in (float("nan"), float("inf"), float("-inf")):
            payload = {"template": [non_finite] + [0.0] * 127, "frames": self.frames}
            response = self.client.post(
                "/verify-1-to-1",
                content=json.dumps(payload, allow_nan=True),
                headers={
                    "x-service-secret": "test-service-secret",
                    "content-type": "application/json",
                },
            )
            self.assertEqual(response.status_code, 422)
        response = self.post({"template": ["bad"] * 128, "frames": self.frames})
        self.assertEqual(response.status_code, 422)

    def test_bad_frame_count_rejected(self):
        response = self.post({"template": self.template, "frames": self.frames[:2]})
        self.assertEqual(response.status_code, 422)

    def test_contract_rejects_a_template_list_or_extra_roster_fields(self):
        self.assertEqual(self.post({"templates": [self.template], "frames": self.frames}).status_code, 422)
        self.assertEqual(self.post({"template": self.template, "frames": self.frames, "cadet_ids": ["A", "B"]}).status_code, 422)

    def test_detection_recognition_and_pad_fail_closed_per_frame(self):
        with patch.object(main.pipeline, "process", side_effect=[FacePipelineError("NO_FACE", "x"), FacePipelineError("EMBEDDING_INVALID", "x"), {"embedding": self.template, "pad": {"live": False, "score": .1}, "quality": {"score": .8}}]):
            response = self.post()
        self.assertEqual(response.status_code, 200)
        self.assertEqual([row["verdict"] for row in response.json()["results"]], ["NO_FACE", "MODEL_UNAVAILABLE", "SPOOF_SUSPECTED"])
        self.assertIs(response.json()["results"][2]["pad_passed"], False)

    def test_valid_base64_with_invalid_jpeg_is_reported_as_invalid_image(self):
        invalid_jpeg = base64.b64encode(b"synthetic-not-a-jpeg").decode()
        with patch.object(main.pipeline, "process", side_effect=FacePipelineError("IMAGE_DECODE_FAILED", "synthetic invalid image")):
            response = self.post({"template": self.template, "frames": [invalid_jpeg, *self.frames[1:]]})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["results"][0]["verdict"], "INVALID_IMAGE")
        self.assertIsNone(response.json()["results"][0]["pad_passed"])

    def test_malformed_pad_or_quality_evidence_fails_closed(self):
        outputs = [
            {"embedding": self.template, "pad": {"live": True, "score": True}, "quality": {"score": .8}},
            {"embedding": self.template, "pad": {"live": True, "score": float("nan")}, "quality": {"score": .8}},
            {"embedding": self.template, "pad": {"live": True, "score": .9}, "quality": {"score": float("nan")}},
        ]
        with patch.object(main.pipeline, "process", side_effect=outputs):
            response = self.post()
        self.assertEqual(response.status_code, 200)
        self.assertEqual([row["verdict"] for row in response.json()["results"]], ["MODEL_UNAVAILABLE"] * 3)

    def test_service_authentication_is_required(self):
        response = self.client.post("/verify-1-to-1", json=self.payload)
        self.assertEqual(response.status_code, 401)

    def test_bad_frame_encoding_is_rejected(self):
        response = self.post({"template": self.template, "frames": ["%%%", *self.frames[1:]]})
        self.assertEqual(response.status_code, 422)

    def test_hosted_runtime_marker_disables_local_face_service_mode(self):
        with patch.dict(os.environ, {"FACE_SERVICE_MODE": "local-volunteer", "RENDER": "true"}, clear=True):
            self.assertFalse(local_volunteer_mode())

    def test_docker_local_publish_is_loopback_only(self):
        compose = Path(__file__).resolve().parents[1] / "compose.local.yaml"
        source = compose.read_text(encoding="utf-8")
        self.assertIn('"127.0.0.1:8765:8000"', source)


class OneToOneBodyLimitTests(unittest.IsolatedAsyncioTestCase):
    async def _invoke(self, headers, chunks):
        called = False
        messages = []
        iterator = iter(chunks)

        async def downstream(scope, receive, send):
            nonlocal called
            called = True

        async def receive():
            return next(iterator)

        async def send(message):
            messages.append(message)

        middleware = main.OneToOneBodyLimitMiddleware(downstream)
        await middleware({"type": "http", "method": "POST", "path": "/verify-1-to-1", "headers": headers}, receive, send)
        return called, messages

    async def test_declared_content_length_is_rejected_before_json_parser(self):
        called, messages = await self._invoke(
            [(b"content-length", str(main.MAX_ONE_TO_ONE_BODY_BYTES + 1).encode())],
            [],
        )
        self.assertFalse(called)
        self.assertEqual(messages[0]["status"], 413)

    async def test_streamed_chunked_body_is_limited_before_json_parser(self):
        called, messages = await self._invoke(
            [(b"transfer-encoding", b"chunked")],
            [
                {"type": "http.request", "body": b"a" * main.MAX_ONE_TO_ONE_BODY_BYTES, "more_body": True},
                {"type": "http.request", "body": b"b", "more_body": False},
            ],
        )
        self.assertFalse(called)
        self.assertEqual(messages[0]["status"], 413)


if __name__ == "__main__":
    unittest.main()
