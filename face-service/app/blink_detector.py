"""Pinned MediaPipe Face Landmarker EAR extraction for local active-liveness tests."""
from __future__ import annotations

import hashlib
import json
import os
import threading
from pathlib import Path
from typing import Optional

import cv2
import numpy as np


class BlinkDetectorError(RuntimeError):
    pass


def eye_aspect_ratio(points: np.ndarray) -> float:
    """Six-point EAR: (two vertical spans) / (2 * horizontal span)."""
    if points.shape != (6, 2) or not np.isfinite(points).all():
        raise ValueError("EYE_LANDMARKS_INVALID")
    horizontal = float(np.linalg.norm(points[0] - points[3]))
    if horizontal < 1e-6:
        raise ValueError("EYE_LANDMARKS_INVALID")
    vertical_a = float(np.linalg.norm(points[1] - points[5]))
    vertical_b = float(np.linalg.norm(points[2] - points[4]))
    return (vertical_a + vertical_b) / (2.0 * horizontal)


class MediaPipeBlinkDetector:
    """Loads a separately checksum-verified Google Face Landmarker task bundle."""

    EXPECTED_SHA256 = "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff"
    LEFT_EYE = (33, 160, 158, 133, 153, 144)
    RIGHT_EYE = (362, 385, 387, 263, 373, 380)

    def __init__(self, model_dir: Optional[Path] = None) -> None:
        self.model_dir = model_dir or Path(os.getenv("FACE_MODELS_DIR", str(Path(__file__).resolve().parents[1] / "models")))
        self._task = None
        self._lock = threading.Lock()

    def load(self) -> None:
        if self._task is not None:
            return
        task_path = Path(os.getenv("FACE_LANDMARKER_MODEL", str(self.model_dir / "face_landmarker.task")))
        try:
            manifest = json.loads((self.model_dir / "download-manifest.json").read_text(encoding="utf-8"))
            item = manifest.get(task_path.name)
            actual = hashlib.sha256(task_path.read_bytes()).hexdigest()
            if not item or item.get("sha256") != self.EXPECTED_SHA256 or actual != self.EXPECTED_SHA256:
                raise BlinkDetectorError("ACTIVE_LIVENESS_MODEL_CHECKSUM_INVALID")
            import mediapipe as mp
            options = mp.tasks.vision.FaceLandmarkerOptions(
                base_options=mp.tasks.BaseOptions(model_asset_path=str(task_path)),
                running_mode=mp.tasks.vision.RunningMode.IMAGE,
                num_faces=2,
                output_face_blendshapes=False,
                output_facial_transformation_matrixes=False,
            )
            self._task = mp.tasks.vision.FaceLandmarker.create_from_options(options)
        except BlinkDetectorError:
            raise
        except Exception as error:
            raise BlinkDetectorError("ACTIVE_LIVENESS_UNAVAILABLE") from error

    @property
    def ready(self) -> bool:
        try:
            self.load()
            return True
        except BlinkDetectorError:
            return False

    def eye_ratios(self, jpeg: bytes) -> tuple[float, float]:
        self.load()
        bgr = cv2.imdecode(np.frombuffer(jpeg, dtype=np.uint8), cv2.IMREAD_COLOR)
        if bgr is None or bgr.size == 0:
            raise BlinkDetectorError("IMAGE_DECODE_FAILED")
        import mediapipe as mp
        rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
        image = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
        with self._lock:
            result = self._task.detect(image)
        if len(result.face_landmarks) != 1:
            raise BlinkDetectorError("MULTIPLE_FACES" if len(result.face_landmarks) > 1 else "NO_FACE")
        landmarks = result.face_landmarks[0]
        points = np.asarray([(point.x, point.y) for point in landmarks], dtype=np.float32)
        return (eye_aspect_ratio(points[list(self.LEFT_EYE)]), eye_aspect_ratio(points[list(self.RIGHT_EYE)]))


blink_detector = MediaPipeBlinkDetector()
