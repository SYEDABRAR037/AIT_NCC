import unittest

import numpy as np

from app.face_pipeline import FacePipelineError, anti_spoof_class_index, enrollment_quality_min, estimate_pose, expand_face_patch, quality_metrics


class FacePipelineContractTests(unittest.TestCase):
    def test_minivision_class_one_is_live_after_softmax(self) -> None:
        index, live_score = anti_spoof_class_index(np.array([[0.0, 3.0, -1.0]], dtype=np.float32))
        self.assertEqual(index, 1)
        self.assertGreater(live_score, 0.9)

    def test_invalid_pad_output_fails_closed(self) -> None:
        with self.assertRaises(FacePipelineError) as caught:
            anti_spoof_class_index(np.array([0.1, float("nan"), 0.3]))
        self.assertEqual(caught.exception.code, "PAD_MODEL_OUTPUT_INVALID")

    def test_minivision_scale_crops_are_bounded_and_resize_to_80(self) -> None:
        frame = np.zeros((240, 320, 3), dtype=np.uint8)
        face = np.array([130, 70, 60, 80, *([0] * 11)], dtype=np.float32)
        v2 = expand_face_patch(frame, face, 2.7)
        v1se = expand_face_patch(frame, face, 4.0)
        self.assertEqual(v2.shape, (80, 80, 3))
        self.assertEqual(v1se.shape, (80, 80, 3))
        self.assertEqual(v2.dtype, np.uint8)

    def test_synthetic_blurred_face_region_fails_quality_gate(self) -> None:
        frame = np.full((200, 200, 3), 100, dtype=np.uint8)
        face = np.array([50, 50, 100, 100, *([0] * 11)], dtype=np.float32)
        with self.assertRaises(FacePipelineError) as caught:
            quality_metrics(frame, face)
        self.assertEqual(caught.exception.code, "FACE_BLURRY")

    def test_minimum_face_pixels_threshold_is_adjustable(self) -> None:
        checker = (np.indices((200, 200)).sum(axis=0) % 2 * 180 + 40).astype(np.uint8)
        frame = np.repeat(checker[:, :, None], 3, axis=2)
        face = np.array([70, 70, 60, 60, *([0] * 11)], dtype=np.float32)
        with self.assertRaises(FacePipelineError) as caught:
            quality_metrics(frame, face, min_face_px=80)
        self.assertEqual(caught.exception.code, "FACE_TOO_FAR")

    def test_quality_gate_names_dark_face_reason(self) -> None:
        checker = (np.indices((200, 200)).sum(axis=0) % 2 * 10).astype(np.uint8)
        frame = np.repeat(checker[:, :, None], 3, axis=2)
        with self.assertRaises(FacePipelineError) as caught:
            quality_metrics(frame, np.array([50, 50, 100, 100, *([0] * 11)], dtype=np.float32))
        self.assertEqual(caught.exception.code, "FACE_TOO_DARK")

    def test_backlit_face_has_specific_guidance_code(self) -> None:
        checker = (np.indices((200, 200)).sum(axis=0) % 2 * 40 + 40).astype(np.uint8)
        frame = np.full((200, 200, 3), 220, dtype=np.uint8)
        frame[50:150, 50:150] = np.repeat(checker[50:150, 50:150, None], 3, axis=2)
        with self.assertRaises(FacePipelineError) as caught:
            quality_metrics(frame, np.array([50, 50, 100, 100, *([0] * 11)], dtype=np.float32))
        self.assertEqual(caught.exception.code, "FACE_BACKLIT")

    def test_enrollment_quality_floor_is_separate_and_configurable(self) -> None:
        from unittest.mock import patch
        with patch.dict("os.environ", {"ENROLL_SAMPLE_QUALITY_MIN": "0.55"}):
            self.assertEqual(enrollment_quality_min(), 0.55)
        with patch.dict("os.environ", {"ENROLL_SAMPLE_QUALITY_MIN": "1.2"}):
            with self.assertRaises(FacePipelineError) as caught:
                enrollment_quality_min()
        self.assertEqual(caught.exception.code, "ENROLL_QUALITY_CONFIG_INVALID")

    def test_yunet_landmark_pose_guidance_classifies_front_and_turn(self) -> None:
        front = np.zeros(15, dtype=np.float32)
        front[4:14] = [40, 40, 60, 40, 50, 50, 42, 65, 58, 65]
        self.assertEqual(estimate_pose(front)["pose"], "FRONT")
        left = front.copy()
        left[8] = 55
        self.assertEqual(estimate_pose(left)["pose"], "LEFT")
        right = front.copy()
        right[8] = 45
        self.assertEqual(estimate_pose(right)["pose"], "RIGHT")
        turned = front.copy()
        turned[8] = 70
        self.assertEqual(estimate_pose(turned)["pose"], "TURNED_TOO_FAR")
        up = front.copy()
        up[9] = 45
        self.assertEqual(estimate_pose(up)["pose"], "FRONT")
        down = front.copy()
        down[9] = 60
        self.assertEqual(estimate_pose(down)["pose"], "FRONT")


if __name__ == "__main__":
    unittest.main()
