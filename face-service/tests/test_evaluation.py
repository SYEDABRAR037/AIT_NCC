import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from evaluate import match_embedding  # noqa: E402


class EvaluationMetricTests(unittest.TestCase):
    def test_synthetic_gallery_matches_subject_and_reports_margin(self) -> None:
        gallery = {
            "TEST-SUBJECT-A": [1.0] + [0.0] * 127,
            "TEST-SUBJECT-B": [0.0, 1.0] + [0.0] * 126,
        }
        subject, score, margin = match_embedding([1.0] + [0.0] * 127, gallery, 0.45, 0.08)
        self.assertEqual(subject, "TEST-SUBJECT-A")
        self.assertAlmostEqual(score, 1.0)
        self.assertGreater(margin, 0.08)

    def test_ambiguous_synthetic_gallery_is_rejected(self) -> None:
        same = [1.0] + [0.0] * 127
        subject, _, margin = match_embedding(same, {"TEST-A": same, "TEST-B": same}, 0.45, 0.08)
        self.assertIsNone(subject)
        self.assertAlmostEqual(margin, 0.0)

    def test_invalid_embedding_fails_closed(self) -> None:
        subject, score, margin = match_embedding([float("nan")], {"TEST-A": [1.0] + [0.0] * 127}, 0.45, 0.08)
        self.assertIsNone(subject)
        self.assertEqual(score, -1.0)
        self.assertEqual(margin, -1.0)


if __name__ == "__main__":
    unittest.main()
