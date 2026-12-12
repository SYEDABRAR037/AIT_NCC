import hashlib
import json
import runpy
import tempfile
import unittest
from pathlib import Path

from app.face_pipeline import FacePipeline, FacePipelineError
from app.model_identity import PINNED_ARTIFACTS, SFACE_DESCRIPTOR_FORMAT, SFACE_MODEL_NAME, SFACE_MODEL_VERSION, SFACE_PROVIDER_ID


ROOT = Path(__file__).resolve().parents[1]


class PinnedModelContractTests(unittest.TestCase):
    def test_provider_contract_is_pinned_to_download_manifest_sources(self):
        downloader = runpy.run_path(str(ROOT / "scripts" / "download_models.py"))
        artifacts = downloader["ARTIFACTS"]
        self.assertEqual(artifacts["face_detection_yunet_2023mar.onnx"]["sha256"], PINNED_ARTIFACTS["face_detection_yunet_2023mar.onnx"]["sha256"])
        self.assertEqual(artifacts["face_recognition_sface_2021dec.onnx"]["sha256"], PINNED_ARTIFACTS["face_recognition_sface_2021dec.onnx"]["sha256"])
        self.assertEqual(artifacts["2.7_80x80_MiniFASNetV2.pth"]["sha256"], PINNED_ARTIFACTS["MiniFASNetV2.onnx"]["source_checkpoint_sha256"])
        self.assertEqual(artifacts["4_0_0_80x80_MiniFASNetV1SE.pth"]["sha256"], PINNED_ARTIFACTS["MiniFASNetV1SE.onnx"]["source_checkpoint_sha256"])
        self.assertEqual(SFACE_PROVIDER_ID, "local-yunet-sface-minifasnet")
        self.assertEqual(SFACE_MODEL_NAME, "opencv-yunet-sface-dual-minifasnet")
        self.assertEqual(SFACE_DESCRIPTOR_FORMAT, "sface-float32-128-v1")
        for expected_hash in (item["sha256"] for item in PINNED_ARTIFACTS.values()):
            self.assertIn(expected_hash, SFACE_MODEL_VERSION)

    def test_runtime_rejects_unpinned_synthetic_artifact_without_inference(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            model_path = Path(temp_dir) / "face_detection_yunet_2023mar.onnx"
            model_path.write_bytes(b"synthetic-not-model" * 100)
            pipeline = FacePipeline(Path(temp_dir))
            with self.assertRaises(FacePipelineError) as error:
                pipeline._verify_file(model_path.name)
            self.assertEqual(error.exception.code, "MODEL_CHECKSUM_INVALID")

    def test_runtime_rejects_a_manifest_that_claims_a_different_artifact(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            model_path = Path(temp_dir) / "face_detection_yunet_2023mar.onnx"
            synthetic = b"synthetic-not-model" * 100
            model_path.write_bytes(synthetic)
            (Path(temp_dir) / "download-manifest.json").write_text(json.dumps({
                model_path.name: {"sha256": hashlib.sha256(synthetic).hexdigest(), "revision": "untrusted-fixture"},
            }), encoding="utf-8")
            pipeline = FacePipeline(Path(temp_dir))
            with self.assertRaises(FacePipelineError) as error:
                pipeline._verify_manifest_entry(model_path.name)
            self.assertEqual(error.exception.code, "MODEL_CHECKSUM_INVALID")


if __name__ == "__main__":
    unittest.main()
