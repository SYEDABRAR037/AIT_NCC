import unittest
from unittest.mock import patch

from app.gallery import EphemeralGalleryStore
from app.schemas import GalleryTemplate


class EphemeralGalleryStoreTests(unittest.TestCase):
    def setUp(self) -> None:
        self.store = EphemeralGalleryStore()

    def test_gallery_is_session_scoped_and_expires(self) -> None:
        template = GalleryTemplate(cadet_id="TEST-CADET-001", embedding=[0.1] + [0.0] * 127)
        with patch("app.gallery.time.time", return_value=1000.0):
            expires_at = self.store.replace("TEST-SESSION-001", [template], 60)
            self.assertEqual(expires_at, 1060.0)
            self.assertEqual(len(self.store.get("TEST-SESSION-001").templates), 1)
            self.assertIsNone(self.store.get("TEST-SESSION-OTHER"))
        with patch("app.gallery.time.time", return_value=1060.0):
            self.assertIsNone(self.store.get("TEST-SESSION-001"))
            self.assertEqual(self.store.clear_expired(), 0)

    def test_duplicate_subjects_and_non_finite_embeddings_are_rejected(self) -> None:
        duplicate = GalleryTemplate(cadet_id="TEST-CADET-001", embedding=[0.1] + [0.0] * 127)
        with self.assertRaisesRegex(ValueError, "GALLERY_DUPLICATE_SUBJECT"):
            self.store.replace("TEST-SESSION-001", [duplicate, duplicate], 60)

        invalid = GalleryTemplate(cadet_id="TEST-CADET-002", embedding=[float("nan")] + [0.0] * 127)
        with self.assertRaisesRegex(ValueError, "GALLERY_TEMPLATE_INVALID"):
            self.store.replace("TEST-SESSION-002", [invalid], 60)

    def test_delete_removes_temporary_gallery(self) -> None:
        template = GalleryTemplate(cadet_id="TEST-CADET-001", embedding=[0.1] + [0.0] * 127)
        self.store.replace("TEST-SESSION-001", [template], 60)
        self.store.delete("TEST-SESSION-001")
        self.assertIsNone(self.store.get("TEST-SESSION-001"))


if __name__ == "__main__":
    unittest.main()
