import math
import threading
import time
from dataclasses import dataclass
from typing import Optional

from .schemas import GalleryTemplate


@dataclass
class Gallery:
    templates: tuple[GalleryTemplate, ...]
    expires_at: float


class EphemeralGalleryStore:
    """Process-memory gallery; intentionally has no disk persistence."""

    def __init__(self) -> None:
        self._items: dict[str, Gallery] = {}
        self._lock = threading.RLock()

    def replace(self, session_id: str, templates: list[GalleryTemplate], ttl_seconds: int) -> float:
        if not session_id or len(session_id) > 128:
            raise ValueError("SESSION_ID_INVALID")
        if len({row.cadet_id for row in templates}) != len(templates):
            raise ValueError("GALLERY_DUPLICATE_SUBJECT")
        for row in templates:
            if len(row.embedding) != 128 or not all(math.isfinite(value) for value in row.embedding):
                raise ValueError("GALLERY_TEMPLATE_INVALID")
        expires_at = time.time() + ttl_seconds
        with self._lock:
            self._items[session_id] = Gallery(tuple(templates), expires_at)
        return expires_at

    def get(self, session_id: str) -> Optional[Gallery]:
        with self._lock:
            item = self._items.get(session_id)
            if item is None:
                return None
            if item.expires_at <= time.time():
                del self._items[session_id]
                return None
            return item

    def delete(self, session_id: str) -> None:
        with self._lock:
            self._items.pop(session_id, None)

    def clear_expired(self) -> int:
        now = time.time()
        with self._lock:
            expired = [key for key, item in self._items.items() if item.expires_at <= now]
            for key in expired:
                del self._items[key]
        return len(expired)


galleries = EphemeralGalleryStore()
