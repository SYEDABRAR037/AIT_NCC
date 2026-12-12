import base64
import os
import unittest
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest.mock import patch

from fastapi.testclient import TestClient
from pydantic import ValidationError

from app import main
from app.gallery import score_embedding_against_gallery
from app.schemas import AtomicRosterFrameResult, AtomicRosterScanRequest


SECRET = "synthetic-service-secret-with-sufficient-length"
FRAMES_A = [base64.b64encode(f"A-frame-{i}".encode()).decode() for i in range(3)]
FRAMES_B = [base64.b64encode(f"B-frame-{i}".encode()).decode() for i in range(3)]
GALLERY_A = [{"cadet_id": "SYNTH-A", "embedding": [1.0] + [0.0] * 127}]
GALLERY_B = [{"cadet_id": "SYNTH-B", "embedding": [0.0, 1.0] + [0.0] * 126}]


def response_for(cadet_id: str):
    return {"embedding": ([1.0] + [0.0] * 127 if cadet_id == "SYNTH-A"
                          else [0.0, 1.0] + [0.0] * 126),
            "pad": {"live": True, "score": 0.99}, "quality": {"score": 0.9}}


class AtomicRosterContractTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(main.app)
        self.auth = {"x-service-secret": SECRET}
        self.payload = {"gallery": GALLERY_A, "frames": FRAMES_A}

    def post(self, payload=None, headers=None):
        return self.client.post("/identify-roster", json=payload or self.payload,
                                headers=self.auth if headers is None else headers)

    def test_service_authentication_is_required(self):
        with patch.dict(os.environ, {"FACE_SERVICE_SECRET": SECRET}, clear=True), \
                patch.object(main, "require_processing_ready"):
            self.assertEqual(self.post(headers={}).status_code, 401)
            self.assertEqual(self.post(headers={"x-service-secret": "wrong"}).status_code, 401)

    def test_three_frames_use_only_the_same_request_gallery_and_no_retained_state(self):
        processed = []

        def fake_process(frame):
            processed.append(bytes(frame))
            return response_for("SYNTH-A")

        with patch.dict(os.environ, {"FACE_SERVICE_SECRET": SECRET}, clear=True), \
                patch.object(main, "require_processing_ready"), \
                patch.object(main.pipeline, "process", side_effect=fake_process), \
                patch.object(main, "score_embedding_against_gallery", wraps=main.score_embedding_against_gallery) as score:
            first = self.post()
            second = self.post({"gallery": GALLERY_B, "frames": FRAMES_B})

        self.assertEqual(first.status_code, 200)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(len(processed), 6)
        self.assertEqual(processed, [base64.b64decode(frame) for frame in FRAMES_A + FRAMES_B])
        self.assertEqual(score.call_count, 6)
        self.assertEqual([call.args[1][0].cadet_id for call in score.call_args_list],
                         ["SYNTH-A"] * 3 + ["SYNTH-B"] * 3)
        self.assertEqual([row["matched_subject"] for row in first.json()["results"]], ["SYNTH-A"] * 3)
        # Mocked inference emits A's descriptor, which must not match B's isolated gallery.
        self.assertEqual([row["verdict"] for row in second.json()["results"]], ["NO_MATCH"] * 3)
        self.assertFalse(hasattr(main, "galleries"))

    def test_concurrent_operators_and_sessions_have_request_local_galleries(self):
        barrier = Barrier(2)
        def fake_process(frame):
            barrier.wait(timeout=5)
            return response_for("SYNTH-A" if bytes(frame).startswith(b"A-") else "SYNTH-B")

        def request(gallery, frames):
            with TestClient(main.app) as client:
                return client.post("/identify-roster", json={"gallery": gallery, "frames": frames}, headers=self.auth)

        with patch.dict(os.environ, {"FACE_SERVICE_SECRET": SECRET}, clear=True), \
                patch.object(main, "require_processing_ready"), \
                patch.object(main.pipeline, "process", side_effect=fake_process):
            with ThreadPoolExecutor(max_workers=2) as executor:
                first = executor.submit(request, GALLERY_A, FRAMES_A)
                second = executor.submit(request, GALLERY_B, FRAMES_B)
                result_a, result_b = first.result(timeout=10), second.result(timeout=10)

        self.assertEqual(result_a.status_code, 200)
        self.assertEqual(result_b.status_code, 200)
        self.assertEqual({row["matched_subject"] for row in result_a.json()["results"]}, {"SYNTH-A"})
        self.assertEqual({row["matched_subject"] for row in result_b.json()["results"]}, {"SYNTH-B"})

    def test_spoof_verdict_is_returned_even_when_other_frames_match(self):
        results = iter([
            response_for("SYNTH-A"),
            {"embedding": [1.0] + [0.0] * 127, "pad": {"live": False, "score": 0.1}, "quality": {"score": 0.9}},
            response_for("SYNTH-A"),
        ])
        with patch.dict(os.environ, {"FACE_SERVICE_SECRET": SECRET}, clear=True), \
                patch.object(main, "require_processing_ready"), \
                patch.object(main.pipeline, "process", side_effect=lambda _frame: next(results)):
            response = self.post()
        rows = response.json()["results"]
        self.assertEqual(response.status_code, 200)
        self.assertEqual(rows[1]["verdict"], "SPOOF_SUSPECTED")
        self.assertIs(rows[1]["pad_passed"], False)
        self.assertIsNone(rows[1]["matched_subject"])

    def test_schema_rejects_missing_malformed_duplicate_and_nonfinite_templates(self):
        with self.assertRaises(ValidationError):
            AtomicRosterScanRequest.model_validate({"gallery": [], "frames": FRAMES_A})
        with self.assertRaises(ValidationError):
            AtomicRosterScanRequest.model_validate({"gallery": [{"cadet_id": "A", "embedding": [1.0] * 127}], "frames": FRAMES_A})
        with self.assertRaises(ValidationError):
            AtomicRosterScanRequest.model_validate({"gallery": GALLERY_A * 2, "frames": FRAMES_A})
        for value in (float("nan"), float("inf"), float("-inf")):
            malformed = [{"cadet_id": "A", "embedding": [1.0] * 127 + [value]}]
            with self.assertRaises(ValidationError):
                AtomicRosterScanRequest.model_validate({"gallery": malformed, "frames": FRAMES_A})

    def test_frame_response_schema_requires_verdict_specific_pad_and_match_evidence(self):
        with self.assertRaises(ValidationError):
            AtomicRosterFrameResult(verdict="MATCH", pad_passed=False, matched_subject="SYNTH-A",
                                    confidence=.9, margin=.2, liveness_score=.9, quality_score=.9)
        with self.assertRaises(ValidationError):
            AtomicRosterFrameResult(verdict="SPOOF_SUSPECTED", pad_passed=False, matched_subject="SYNTH-A",
                                    liveness_score=.1)
        with self.assertRaises(ValidationError):
            AtomicRosterFrameResult(verdict="NO_FACE", pad_passed=None, confidence=.9)

    def test_invalid_frame_encoding_and_oversize_decoded_frame_fail_closed(self):
        with patch.dict(os.environ, {"FACE_SERVICE_SECRET": SECRET}, clear=True), \
                patch.object(main, "require_processing_ready"):
            invalid = self.post({"gallery": GALLERY_A, "frames": ["%%%", *FRAMES_A[1:]]})
            oversized_data = base64.b64encode(b"x" * (main.MAX_FRAME_BYTES + 1)).decode()
            oversized = self.post({"gallery": GALLERY_A, "frames": [oversized_data, *FRAMES_A[1:]]})
        self.assertEqual(invalid.status_code, 422)
        self.assertEqual(oversized.status_code, 413)

    def test_exception_clears_request_frames_probe_and_gallery(self):
        payload = AtomicRosterScanRequest.model_validate(self.payload)
        frame_refs = []
        descriptor = [1.0] + [0.0] * 127
        def fake_process(frame):
            frame_refs.append(frame)
            return {"embedding": descriptor, "pad": {"live": True, "score": .9}, "quality": {"score": .9}}

        with patch.object(main.pipeline, "process", side_effect=fake_process), \
                patch.object(main, "score_embedding_against_gallery", side_effect=RuntimeError("synthetic failure")):
            result = main._atomic_roster_scan(payload)
        self.assertEqual([row.verdict for row in result.results], ["MODEL_UNAVAILABLE"] * 3)
        self.assertTrue(all(bytes(frame) == b"\x00" * len(frame) for frame in frame_refs))
        self.assertEqual(descriptor, [0.0] * 128)
        self.assertEqual(payload.gallery[0].embedding, [0.0] * 128)
        self.assertEqual(payload.frames, ["", "", ""])

    def test_gallery_scoring_does_not_retain_state_between_calls(self):
        import numpy as np
        from app.schemas import AtomicRosterTemplate
        first = AtomicRosterTemplate(cadet_id="SYNTH-A", embedding=GALLERY_A[0]["embedding"])
        second = AtomicRosterTemplate(cadet_id="SYNTH-B", embedding=GALLERY_B[0]["embedding"])
        probe = np.asarray(GALLERY_A[0]["embedding"], dtype=np.float32)
        self.assertEqual(score_embedding_against_gallery(probe, [first])[0], "SYNTH-A")
        self.assertEqual(score_embedding_against_gallery(probe, [second])[0], "SYNTH-B")


if __name__ == "__main__":
    unittest.main()
