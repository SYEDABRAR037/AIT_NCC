"""CPU YuNet + SFace + dual MiniFASNet inference for local volunteer testing."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
from typing import Any, Optional

import cv2
import numpy as np
import onnxruntime as ort


class FacePipelineError(ValueError):
    def __init__(self, code: str, message: str, diagnostics: Optional[dict[str, Any]] = None):
        super().__init__(message)
        self.code = code
        self.diagnostics = diagnostics or {}


def quality_metrics(frame: np.ndarray, face: np.ndarray, min_face_px: int = 80) -> dict[str, float]:
    x, y, width, height = (int(max(0, value)) for value in face[:4])
    height_img, width_img = frame.shape[:2]
    x2, y2 = min(width_img, x + width), min(height_img, y + height)
    if x2 <= x or y2 <= y:
        raise FacePipelineError("FACE_QUALITY_FAILED", "Face box is outside the frame.")
    region = frame[y:y2, x:x2]
    gray = cv2.cvtColor(region, cv2.COLOR_BGR2GRAY)
    blur = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    brightness = float(np.mean(gray))
    # Compare the face to a surrounding ring; a dark face against a bright
    # background is a backlight problem even when the frame average is high.
    ring = np.ones(frame.shape[:2], dtype=np.uint8)
    ring[y:y2, x:x2] = 0
    background_pixels = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)[ring.astype(bool)]
    background_brightness = float(np.mean(background_pixels)) if background_pixels.size else brightness
    face_ratio = float((x2 - x) * (y2 - y) / (width_img * height_img))
    score = min(1.0, max(0.0, min(blur / 180.0, 1.0) * 0.45 + min(brightness / 100.0, (255 - brightness) / 70.0, 1.0) * 0.35 + min(face_ratio / 0.18, 1.0) * 0.20))
    diagnostics = {"face_width_px": x2 - x, "face_height_px": y2 - y, "blur_metric": blur,
                   "mean_brightness": brightness, "face_area_ratio": face_ratio,
                   "background_brightness": background_brightness, "quality_score": score}
    if min(x2 - x, y2 - y) < min_face_px or face_ratio < 0.025:
        raise FacePipelineError("FACE_TOO_FAR", "Move closer to the camera.", diagnostics)
    if blur < 25:
        raise FacePipelineError("FACE_BLURRY", "Hold still; the face image is blurry.", diagnostics)
    if background_brightness >= 120 and background_brightness - brightness >= 55:
        raise FacePipelineError("FACE_BACKLIT", "Face is dark against a bright background. Face the light; do not sit with a window behind you.", diagnostics)
    if brightness < 25:
        raise FacePipelineError("FACE_TOO_DARK", "The face is too dark.", diagnostics)
    if brightness > 235:
        raise FacePipelineError("FACE_TOO_BRIGHT", "The face is overexposed.", diagnostics)
    return {"score": score, "blurVariance": blur, "meanBrightness": brightness,
            "backgroundBrightness": background_brightness, "faceAreaRatio": face_ratio}


def enrollment_quality_min() -> float:
    """Local enrollment-only score floor; distinct from PAD and match thresholds."""
    try:
        value = float(os.getenv("ENROLL_SAMPLE_QUALITY_MIN", "0.50"))
    except ValueError as error:
        raise FacePipelineError("ENROLL_QUALITY_CONFIG_INVALID", "ENROLL_SAMPLE_QUALITY_MIN must be numeric.") from error
    if not 0.0 <= value <= 1.0:
        raise FacePipelineError("ENROLL_QUALITY_CONFIG_INVALID", "ENROLL_SAMPLE_QUALITY_MIN must be between zero and one.")
    return value


def estimate_pose(face: np.ndarray) -> dict[str, float | str]:
    """Coarse volunteer-guidance pose from YuNet's five facial landmarks."""
    points = np.asarray(face[4:14], dtype=np.float32).reshape(5, 2)
    right_eye, left_eye, nose, right_mouth, left_mouth = points
    eye_mid = (right_eye + left_eye) / 2
    mouth_mid = (right_mouth + left_mouth) / 2
    eye_span = max(float(np.linalg.norm(right_eye - left_eye)), 1.0)
    vertical_span = max(float(mouth_mid[1] - eye_mid[1]), 1.0)
    yaw = float((nose[0] - eye_mid[0]) / eye_span)
    pitch = float((nose[1] - eye_mid[1]) / vertical_span)
    if abs(yaw) > 0.42:
        pose = "TURNED_TOO_FAR"
    elif yaw >= 0.14:
        pose = "LEFT"
    elif yaw <= -0.14:
        pose = "RIGHT"
    else:
        pose = "FRONT"
    return {"pose": pose, "pose_yaw": yaw, "pose_pitch": pitch}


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
        self._loaded = False

    def _verify_file(self, name: str) -> Path:
        path = self.model_dir / name
        if not path.is_file() or path.stat().st_size < 1024:
            raise FacePipelineError("MODEL_UNAVAILABLE", f"Required local model is missing: {name}")
        return path

    def load(self) -> None:
        if self._loaded:
            return
        yunet = self._verify_file("face_detection_yunet_2023mar.onnx")
        sface = self._verify_file("face_recognition_sface_2021dec.onnx")
        pad_v2 = self._verify_file("MiniFASNetV2.onnx")
        pad_v1se = self._verify_file("MiniFASNetV1SE.onnx")
        try:
            manifest_path = self.model_dir / "download-manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            for path in (yunet, sface, pad_v2, pad_v1se):
                item = manifest.get(path.name)
                if not item or hashlib.sha256(path.read_bytes()).hexdigest() != item.get("sha256"):
                    raise FacePipelineError("MODEL_CHECKSUM_INVALID", f"Local model checksum is not in the verified manifest: {path.name}")
            self._detector = cv2.FaceDetectorYN_create(str(yunet), "", (320, 320), 0.80, 0.30, 5000)
            self._recognizer = cv2.FaceRecognizerSF_create(str(sface), "")
            options = ort.SessionOptions()
            options.intra_op_num_threads = max(1, min(4, os.cpu_count() or 1))
            options.inter_op_num_threads = 1
            options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
            self._pad_models = [
                ("MiniFASNetV2", ort.InferenceSession(str(pad_v2), sess_options=options, providers=["CPUExecutionProvider"]), 2.7),
                ("MiniFASNetV1SE", ort.InferenceSession(str(pad_v1se), sess_options=options, providers=["CPUExecutionProvider"]), 4.0),
            ]
            self._loaded = True
        except FacePipelineError:
            raise
        except Exception as error:
            raise FacePipelineError("MODEL_LOAD_FAILED", "Local face model initialization failed.") from error

    @property
    def ready(self) -> bool:
        try:
            self.load()
            return self._loaded
        except FacePipelineError:
            return False

    def process(self, jpeg: bytes) -> dict[str, Any]:
        self.load()
        encoded = np.frombuffer(jpeg, dtype=np.uint8)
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
        pose = estimate_pose(face)
        min_face_px = int(os.getenv("MIN_FACE_PX", "80"))
        if min_face_px < 40 or min_face_px > 512:
            raise FacePipelineError("THRESHOLD_CONFIG_INVALID", "MIN_FACE_PX must be between 40 and 512.")
        try:
            quality = quality_metrics(frame, face, min_face_px)
        except FacePipelineError as error:
            error.diagnostics.setdefault("detection_score", float(face[14]))
            raise
        aligned = self._recognizer.alignCrop(frame, face)
        vector = np.asarray(self._recognizer.feature(aligned), dtype=np.float32).reshape(-1)
        if vector.size != 128 or not np.isfinite(vector).all():
            raise FacePipelineError("EMBEDDING_INVALID", "SFace returned an invalid feature vector.")
        norm = float(np.linalg.norm(vector))
        if norm < 1e-8:
            raise FacePipelineError("EMBEDDING_INVALID", "SFace returned a zero feature vector.")
        vector = vector / norm

        class_probabilities = []
        class_indices = []
        for _, session, scale in self._pad_models:
            patch = expand_face_patch(frame, face, scale)
            tensor = np.transpose(patch.astype(np.float32), (2, 0, 1))[None, ...]
            input_name = session.get_inputs()[0].name
            logits = session.run(None, {input_name: tensor})[0]
            class_index, live_score = anti_spoof_class_index(logits)
            class_indices.append(class_index)
            class_probabilities.append(live_score)
        live_score = float(sum(class_probabilities) / len(class_probabilities))
        liveness_min = float(os.getenv("LIVENESS_MIN", os.getenv("PAD_LIVE_MIN", "0.70")))
        if not 0.0 < liveness_min <= 1.0:
            raise FacePipelineError("THRESHOLD_CONFIG_INVALID", "LIVENESS_MIN must be greater than zero and at most one.")
        live = all(index == 1 for index in class_indices) and live_score >= liveness_min
        return {
            "embedding": vector.tolist(),
            "quality": quality,
            "pad": {"live": live, "score": live_score, "modelVotes": class_indices},
            "face": {"width": int(face[2]), "height": int(face[3]), "detectorScore": float(face[14]),
                     "centerXRatio": float((face[0] + face[2] / 2) / width),
                     "centerYRatio": float((face[1] + face[3] / 2) / height)},
            "pose": pose,
        }


pipeline = FacePipeline()
