"""CPU YuNet + SFace + dual MiniFASNet inference for local volunteer testing."""
from __future__ import annotations

import hashlib
import json
import os
import threading
from pathlib import Path
from typing import Any, Optional

import cv2
import numpy as np
import onnxruntime as ort
from .model_identity import PINNED_ARTIFACTS


class FacePipelineError(ValueError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _zero_array(value: Any) -> None:
    if isinstance(value, np.ndarray) and value.flags.writeable:
        value.fill(0)


def quality_metrics(frame: np.ndarray, face: np.ndarray) -> dict[str, float]:
    x, y, width, height = (int(max(0, value)) for value in face[:4])
    height_img, width_img = frame.shape[:2]
    x2, y2 = min(width_img, x + width), min(height_img, y + height)
    if x2 <= x or y2 <= y:
        raise FacePipelineError("FACE_QUALITY_FAILED", "Face box is outside the frame.")
    region = frame[y:y2, x:x2]
    gray = cv2.cvtColor(region, cv2.COLOR_BGR2GRAY)
    blur = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    brightness = float(np.mean(gray))
    face_ratio = float((x2 - x) * (y2 - y) / (width_img * height_img))
    score = min(1.0, max(0.0, min(blur / 180.0, 1.0) * 0.45 + min(brightness / 100.0, (255 - brightness) / 70.0, 1.0) * 0.35 + min(face_ratio / 0.18, 1.0) * 0.20))
    if min(x2 - x, y2 - y) < 80 or blur < 25 or brightness < 25 or brightness > 235 or face_ratio < 0.025:
        raise FacePipelineError("FACE_QUALITY_FAILED", "Face is too small, blurred, dark, or overexposed.")
    return {"score": score, "blurVariance": blur, "meanBrightness": brightness, "faceAreaRatio": face_ratio}


def expand_face_patch(frame: np.ndarray, face: np.ndarray, scale: float) -> np.ndarray:
    x, y, width, height = (float(value) for value in face[:4])
    height_img, width_img = frame.shape[:2]
    scale = min((height_img - 1) / height, (width_img - 1) / width, scale)
    center_x, center_y = x + width / 2.0, y + height / 2.0
    left = center_x - width * scale / 2.0
    top = center_y - height * scale / 2.0
    right = center_x + width * scale / 2.0
    bottom = center_y + height * scale / 2.0
    if left < 0:
        right -= left
        left = 0
    if top < 0:
        bottom -= top
        top = 0
    if right > width_img - 1:
        left -= right - width_img + 1
        right = width_img - 1
    if bottom > height_img - 1:
        top -= bottom - height_img + 1
        bottom = height_img - 1
    x1, y1, x2, y2 = int(left), int(top), int(right), int(bottom)
    if x2 <= x1 or y2 <= y1:
        raise FacePipelineError("FACE_QUALITY_FAILED", "Face crop is invalid.")
    return cv2.resize(frame[y1:y2 + 1, x1:x2 + 1], (80, 80))


def anti_spoof_class_index(logits: np.ndarray) -> tuple[int, float]:
    """Mirror MiniVision test.py: softmax and class 1 is the real/live class."""
    values = np.asarray(logits, dtype=np.float32).reshape(-1)
    if values.size != 3 or not np.isfinite(values).all():
        raise FacePipelineError("PAD_MODEL_OUTPUT_INVALID", "PAD model returned invalid logits.")
    shifted = values - np.max(values)
    probabilities = np.exp(shifted) / np.sum(np.exp(shifted))
    return int(np.argmax(probabilities)), float(probabilities[1])


class FacePipeline:
    def __init__(self, model_dir: Optional[Path] = None):
        self.model_dir = model_dir or Path(os.getenv("FACE_MODELS_DIR", str(Path(__file__).resolve().parents[1] / "models")))
        self._detector: Any = None
        self._recognizer: Any = None
        self._pad_models: list[tuple[str, ort.InferenceSession, float]] = []
        self._pad_loaded = False
        self._loaded = False
        self._inference_lock = threading.RLock()

    def _verify_file(self, name: str) -> Path:
        path = self.model_dir / name
        if not path.is_file() or path.stat().st_size < 1024:
            raise FacePipelineError("MODEL_UNAVAILABLE", f"Required local model is missing: {name}")
        pinned = PINNED_ARTIFACTS.get(name)
        if pinned is None or hashlib.sha256(path.read_bytes()).hexdigest() != pinned["sha256"]:
            raise FacePipelineError("MODEL_CHECKSUM_INVALID", f"Local model does not match the pinned artifact: {name}")
        return path

    def _verify_manifest_entry(self, name: str) -> None:
        pinned = PINNED_ARTIFACTS.get(name)
        manifest_path = self.model_dir / "download-manifest.json"
        if not pinned or not manifest_path.is_file():
            raise FacePipelineError("MODEL_CHECKSUM_INVALID", "Pinned model manifest is unavailable.")
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            item = manifest.get(name)
        except (OSError, json.JSONDecodeError, AttributeError):
            item = None
        if not item or item.get("sha256") != pinned["sha256"]:
            raise FacePipelineError("MODEL_CHECKSUM_INVALID", f"Local model manifest does not match the pinned artifact: {name}")
        for field in ("revision", "source_checkpoint", "source_checkpoint_sha256", "source_code_revision"):
            if field in pinned and item.get(field) != pinned[field]:
                raise FacePipelineError("MODEL_CHECKSUM_INVALID", f"Local model provenance does not match the pinned artifact: {name}")

    def load(self) -> None:
        with self._inference_lock:
            self._load_locked()

    def _load_locked(self) -> None:
        if self._loaded:
            return
        yunet = self._verify_file("face_detection_yunet_2023mar.onnx")
        sface = self._verify_file("face_recognition_sface_2021dec.onnx")
        pad_v2 = self._verify_file("MiniFASNetV2.onnx")
        pad_v1se = self._verify_file("MiniFASNetV1SE.onnx")
        try:
            for path in (yunet, sface, pad_v2, pad_v1se):
                self._verify_manifest_entry(path.name)
            self._detector = cv2.FaceDetectorYN_create(str(yunet), "", (320, 320), 0.80, 0.30, 5000)
            self._recognizer = cv2.FaceRecognizerSF_create(str(sface), "")
            self.load_pad_models()
            self._loaded = True
        except FacePipelineError:
            raise
        except Exception as error:
            raise FacePipelineError("MODEL_LOAD_FAILED", "Local face model initialization failed.") from error

    def load_pad_models(self) -> None:
        """Load only MiniFASNet PAD artifacts after the separate PAD release gate."""
        with self._inference_lock:
            self._load_pad_models_locked()

    def _load_pad_models_locked(self) -> None:
        if self._pad_loaded:
            return
        pad_v2 = self._verify_file("MiniFASNetV2.onnx")
        pad_v1se = self._verify_file("MiniFASNetV1SE.onnx")
        try:
            for model_path in (pad_v2, pad_v1se):
                self._verify_manifest_entry(model_path.name)
            options = ort.SessionOptions()
            options.intra_op_num_threads = max(1, min(4, os.cpu_count() or 1))
            options.inter_op_num_threads = 1
            options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
            self._pad_models = [
                ("MiniFASNetV2", ort.InferenceSession(str(pad_v2), sess_options=options, providers=["CPUExecutionProvider"]), 2.7),
                ("MiniFASNetV1SE", ort.InferenceSession(str(pad_v1se), sess_options=options, providers=["CPUExecutionProvider"]), 4.0),
            ]
            self._pad_loaded = True
        except FacePipelineError:
            raise
        except Exception as error:
            raise FacePipelineError("MODEL_LOAD_FAILED", "Local PAD model initialization failed.") from error

    @property
    def ready(self) -> bool:
        try:
            self.load()
            return self._loaded
        except FacePipelineError:
            return False

    def process(self, jpeg: bytes) -> dict[str, Any]:
        # OpenCV's detector has mutable input size and the shared ONNX sessions
        # are process-wide. Serialize each inference operation while request
        # galleries remain independent and local to their callers.
        with self._inference_lock:
            return self._process_locked(jpeg)

    def _process_locked(self, jpeg: bytes) -> dict[str, Any]:
        self.load()
        encoded = np.frombuffer(jpeg, dtype=np.uint8)
        frame = faces = face = aligned = vector = None
        try:
            frame = cv2.imdecode(encoded, cv2.IMREAD_COLOR)
            if frame is None or frame.size == 0:
                raise FacePipelineError("IMAGE_DECODE_FAILED", "Image is not a valid JPEG frame.")
            if min(frame.shape[:2]) < 160 or max(frame.shape[:2]) > 4096:
                raise FacePipelineError("FRAME_DIMENSIONS_INVALID", "Frame dimensions are outside supported bounds.")

            height, width = frame.shape[:2]
            self._detector.setInputSize((width, height))
            _, faces = self._detector.detect(frame)
            if faces is None or len(faces) == 0:
                raise FacePipelineError("NO_FACE", "No face was detected.")
            if len(faces) != 1:
                raise FacePipelineError("MULTIPLE_FACES", "Exactly one face must be visible.")
            face = faces[0]
            quality = quality_metrics(frame, face)
            aligned = self._recognizer.alignCrop(frame, face)
            vector = np.asarray(self._recognizer.feature(aligned), dtype=np.float32).reshape(-1)
            if vector.size != 128 or not np.isfinite(vector).all():
                raise FacePipelineError("EMBEDDING_INVALID", "SFace returned an invalid feature vector.")
            norm = float(np.linalg.norm(vector))
            if norm < 1e-8:
                raise FacePipelineError("EMBEDDING_INVALID", "SFace returned a zero feature vector.")
            vector = vector / norm

            pad = self._predict_pad(frame, face)
            # Enrollment still needs a result value, so return an independent
            # Python list and wipe all NumPy working buffers below.
            return {
                "embedding": vector.tolist(),
                "quality": quality,
                "pad": pad,
                "face": {"width": int(face[2]), "height": int(face[3]), "detectorScore": float(face[14])},
            }
        finally:
            _zero_array(vector)
            _zero_array(aligned)
            _zero_array(face)
            _zero_array(faces)
            _zero_array(frame)
            _zero_array(encoded)

    def process_pad(self, jpeg: bytes, face_box: tuple[float, float, float, float]) -> dict[str, Any]:
        """Run PAD only on the FaceAPI-detected face in this same server-held frame."""
        with self._inference_lock:
            return self._process_pad_locked(jpeg, face_box)

    def _process_pad_locked(self, jpeg: bytes, face_box: tuple[float, float, float, float]) -> dict[str, Any]:
        self.load_pad_models()
        encoded = np.frombuffer(jpeg, dtype=np.uint8)
        frame = cv2.imdecode(encoded, cv2.IMREAD_COLOR)
        if frame is None or frame.size == 0:
            raise FacePipelineError("IMAGE_DECODE_FAILED", "Image is not a valid JPEG frame.")
        if min(frame.shape[:2]) < 160 or max(frame.shape[:2]) > 4096:
            raise FacePipelineError("FRAME_DIMENSIONS_INVALID", "Frame dimensions are outside supported bounds.")
        if len(face_box) != 4 or not np.isfinite(np.asarray(face_box, dtype=np.float64)).all():
            raise FacePipelineError("FACE_BOX_INVALID", "Face box is invalid.")
        x, y, width, height = face_box
        if width < 80 or height < 80 or x < 0 or y < 0 or x + width > frame.shape[1] + 1 or y + height > frame.shape[0] + 1:
            raise FacePipelineError("FACE_BOX_INVALID", "Face box is outside the image bounds.")
        face = np.asarray([x, y, width, height, 1.0], dtype=np.float32)
        quality = quality_metrics(frame, face)
        return {"quality": quality, "pad": self._predict_pad(frame, face)}

    def _predict_pad(self, frame: np.ndarray, face: np.ndarray) -> dict[str, Any]:
        if not self._pad_loaded or len(self._pad_models) != 2:
            raise FacePipelineError("PAD_MODEL_UNAVAILABLE", "Both local PAD models are required.")
        class_probabilities = []
        class_indices = []
        for _, session, scale in self._pad_models:
            patch = expand_face_patch(frame, face, scale)
            tensor = np.transpose(patch.astype(np.float32), (2, 0, 1))[None, ...]
            logits = None
            try:
                input_name = session.get_inputs()[0].name
                logits = session.run(None, {input_name: tensor})[0]
                class_index, live_score = anti_spoof_class_index(logits)
                class_indices.append(class_index)
                class_probabilities.append(live_score)
            finally:
                _zero_array(logits)
                _zero_array(tensor)
                _zero_array(patch)
        live_score = float(sum(class_probabilities) / len(class_probabilities))
        live = all(index == 1 for index in class_indices) and live_score >= float(os.getenv("PAD_LIVE_MIN", "0.70"))
        return {"live": live, "score": live_score, "modelVotes": class_indices}


pipeline = FacePipeline()
