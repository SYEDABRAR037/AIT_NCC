import os
import unittest
from unittest.mock import patch

import numpy as np
from unittest.mock import patch

from app.active_liveness import ActiveChallengeStore, ActiveLivenessError, blink_event, select_challenge
from app.blink_detector import eye_aspect_ratio


class ActiveLivenessTests(unittest.TestCase):
    def test_ear_uses_eye_closure_geometry(self):
        open_eye = np.asarray([[0, 0], [1, -1], [3, -1], [4, 0], [3, 1], [1, 1]], dtype=np.float32)
        closed_eye = np.asarray([[0, 0], [1, -0.1], [3, -0.1], [4, 0], [3, 0.1], [1, 0.1]], dtype=np.float32)
        self.assertGreater(eye_aspect_ratio(open_eye), 0.4)
        self.assertLess(eye_aspect_ratio(closed_eye), 0.1)

    def test_blink_requires_close_then_reopen_after_prompt(self):
        store = ActiveChallengeStore()
        challenge = store.start("s1", "blink", [1.0, 0.0], 0.0, (0.30, 0.30), now=10.0)
        self.assertEqual(challenge.action, "BLINK")
        self.assertEqual(store.observe("s1", challenge.challenge_id, [1.0, 0.0], True, 0.12, 0.12, 0.0, now=10.3), "WAITING_FOR_REOPEN")
        self.assertEqual(store.observe("s1", challenge.challenge_id, [1.0, 0.0], True, 0.30, 0.30, 0.0, now=10.6), "CHALLENGE_PASSED")

    def test_blink_already_closed_when_prompted_is_rejected(self):
        with self.assertRaisesRegex(ActiveLivenessError, "BLINK_TOO_EARLY"):
            ActiveChallengeStore().start("s1", "blink", [1.0], 0.0, (0.1, 0.1), now=10.0)

    def test_no_blink_times_out_after_two_seconds(self):
        store = ActiveChallengeStore()
        challenge = store.start("s1", "blink", [1.0, 0.0], 0.0, (0.3, 0.3), now=10.0)
        # Time before the prompt is delivered must not consume the volunteer's response window.
        self.assertEqual(store.observe("s1", challenge.challenge_id, [1.0, 0.0], True, 0.3, 0.3, 0.0, now=30.0), "WAITING_FOR_BLINK")
        with self.assertRaisesRegex(ActiveLivenessError, "BLINK_NOT_DETECTED"):
            store.observe("s1", challenge.challenge_id, [1.0, 0.0], True, 0.3, 0.3, 0.0, now=32.01)

    def test_face_change_and_passive_spoof_fail_closed(self):
        store = ActiveChallengeStore()
        challenge = store.start("s1", "blink", [1.0, 0.0], 0.0, (0.3, 0.3), now=10.0)
        with self.assertRaisesRegex(ActiveLivenessError, "FACE_CHANGED_DURING_CHALLENGE"):
            store.observe("s1", challenge.challenge_id, [0.0, 1.0], True, 0.1, 0.1, 0.0, now=10.1)
        challenge = store.start("s1", "blink", [1.0, 0.0], 0.0, (0.3, 0.3), now=10.0)
        with self.assertRaisesRegex(ActiveLivenessError, "SPOOF_SUSPECTED"):
            store.observe("s1", challenge.challenge_id, [1.0, 0.0], False, 0.1, 0.1, 0.0, now=10.1)

    def test_match_is_bound_to_blinking_face_and_one_scan_subject(self):
        with patch.dict(os.environ, {"SCAN_CONFIRM_FRAMES": "3"}):
            store = ActiveChallengeStore()
            challenge = store.start("s1", "blink", [1.0, 0.0], 0.0, (0.3, 0.3), now=10.0)
            store.observe("s1", challenge.challenge_id, [1.0, 0.0], True, 0.1, 0.1, 0.0, now=10.2)
            store.observe("s1", challenge.challenge_id, [1.0, 0.0], True, 0.3, 0.3, 0.0, now=10.4)
            store.bind_scan_frame("s1", challenge.challenge_id, [1.0, 0.0], "cadet-a", now=10.5)
            with self.assertRaisesRegex(ActiveLivenessError, "FACE_CHANGED_DURING_CHALLENGE"):
                store.bind_scan_frame("s1", challenge.challenge_id, [1.0, 0.0], "cadet-b", now=10.6)

    def test_random_challenge_chooses_blink_or_turn(self):
        self.assertIn(select_challenge("random"), {"BLINK", "TURN_LEFT", "TURN_RIGHT"})
        self.assertEqual(select_challenge("off"), "OFF")

    def test_random_head_turn_requires_move_and_return(self):
        store = ActiveChallengeStore()
        with patch("app.active_liveness.secrets.choice", return_value="TURN_LEFT"):
            challenge = store.start("s1", "random", [1.0, 0.0], 0.0, (0.3, 0.3), now=10.0)
        self.assertEqual(store.observe("s1", challenge.challenge_id, [1.0, 0.0], True, None, None, 0.2, now=10.3), "WAITING_FOR_RETURN")
        self.assertEqual(store.observe("s1", challenge.challenge_id, [1.0, 0.0], True, None, None, 0.02, now=10.5), "CHALLENGE_PASSED")


if __name__ == "__main__":
    unittest.main()
