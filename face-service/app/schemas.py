from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class GalleryTemplate(StrictModel):
    cadet_id: str = Field(min_length=1, max_length=128)
    embedding: list[float] = Field(min_length=128, max_length=128)


class GalleryRequest(StrictModel):
    templates: list[GalleryTemplate] = Field(max_length=1000)
    expires_in_seconds: int = Field(default=900, ge=30, le=1800)


class GalleryResponse(StrictModel):
    session_id: str
    template_count: int
    expires_at_epoch: int


class VerdictResponse(StrictModel):
    verdict: Literal[
        "MATCH", "NO_MATCH", "NO_FACE", "MULTIPLE_FACES", "LOW_QUALITY",
        "SPOOF_SUSPECTED", "LIVENESS_FAILED", "GALLERY_EMPTY", "SERVICE_UNAVAILABLE", "MODEL_UNAVAILABLE",
        "FACE_TOO_DARK", "FACE_BACKLIT", "FACE_TOO_FAR", "FACE_BLURRY", "FACE_TOO_BRIGHT",
    ]
    message: str
    matched_subject: Optional[str] = None
    confidence: Optional[float] = None
    margin: Optional[float] = None
    reason_code: Optional[str] = None
    embedding: Optional[list[float]] = None
    quality_score: Optional[float] = None
    liveness_score: Optional[float] = None
    detection_score: Optional[float] = None
    face_width_px: Optional[int] = None
    face_height_px: Optional[int] = None
    blur_metric: Optional[float] = None
    mean_brightness: Optional[float] = None
    background_brightness: Optional[float] = None
    face_area_ratio: Optional[float] = None
    pose: Optional[Literal["FRONT", "LEFT", "RIGHT", "UP", "DOWN", "TURNED_TOO_FAR"]] = None
    pose_yaw: Optional[float] = None
    pose_pitch: Optional[float] = None
