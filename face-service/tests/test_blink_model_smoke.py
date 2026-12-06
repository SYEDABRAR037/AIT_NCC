import unittest

from app.blink_detector import blink_detector


class BlinkModelSmokeTests(unittest.TestCase):
    def test_face_landmarker_loads_when_checksum_verified_weights_exist(self):
        if not blink_detector.model_dir.joinpath("face_landmarker.task").is_file():
            self.skipTest("SKIP: run scripts/download_models.py to install the pinned local Face Landmarker task asset")
        blink_detector.load()
        self.assertTrue(blink_detector.ready)


if __name__ == "__main__":
    unittest.main()
