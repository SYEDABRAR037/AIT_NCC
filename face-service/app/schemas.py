from typing import Annotated, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, model_validator


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


FiniteFloat = Annotated[float, Field(allow_inf_nan=False)]


class AtomicRosterTemplate(StrictModel):
    cadet_id: str = Field(min_length=1, max_length=128)
    embedding: list[FiniteFloat] = Field(min_length=128, max_length=128)


class AtomicRosterScanRequest(StrictModel):
    gallery: list[AtomicRosterTemplate] = Field(min_length=1, max_length=1000)
    frames: list[Annotated[str, Field(min_length=1, max_length=2796204)]] = Field(min_length=3, max_length=3)

    @model_validator(mode="after")
    def unique_gallery_subjects(self):
        subject_ids = [row.cadet_id for row in self.gallery]
        if len(set(subject_ids)) != len(subject_ids):
            raise ValueError("GALLERY_DUPLICATE_SUBJECT")
        return self


class OneToOneRequest(StrictModel):
    template: list[float] = Field(min_length=128, max_length=128)
    frames: list[Annotated[str, Field(max_length=2796204)]] = Field(min_length=3, max_length=3)


class OneToOneFrameResult(StrictModel):
    verdict: Literal["MATCH", "NO_MATCH", "NO_FACE", "MULTIPLE_FACES", "LOW_QUALITY", "INVALID_IMAGE", "SPOOF_SUSPECTED", "MODEL_UNAVAILABLE"]
    pad_passed: Optional[bool] = None
    confidence: Optional[float] = Field(default=None, ge=-1, le=1)
    liveness_score: Optional[float] = Field(default=None, ge=0, le=1)
    quality_score: Optional[float] = Field(default=None, ge=0, le=1)


class OneToOneResponse(StrictModel):
    results: list[OneToOneFrameResult] = Field(min_length=3, max_length=3)


class PadResponse(StrictModel):
    live: bool
    score: float = Field(ge=0, le=1)
    model_votes: list[Literal[0, 1, 2]] = Field(min_length=2, max_length=2)
    quality_score: float = Field(ge=0, le=1)


class EnrollmentAnalysisResponse(StrictModel):
    verdict: Literal["MATCH", "LIVENESS_FAILED"]
    provider_id: str
    model_name: str
    model_version: str
    descriptor_format: Literal["sface-float32-128-v1"]
    embedding: Optional[list[float]] = Field(default=None, min_length=128, max_length=128)
    quality_score: Optional[float] = Field(default=None, ge=0, le=1)
    liveness_score: float = Field(ge=0, le=1)


class VerdictResponse(StrictModel):
    verdict: Literal[
        "MATCH", "NO_MATCH", "NO_FACE", "MULTIPLE_FACES", "LOW_QUALITY",
        "SPOOF_SUSPECTED", "LIVENESS_FAILED", "GALLERY_EMPTY", "SERVICE_UNAVAILABLE", "MODEL_UNAVAILABLE",
    ]
    message: str
    matched_subject: Optional[str] = None
    confidence: Optional[float] = None
    margin: Optional[float] = None
    embedding: Optional[list[float]] = None
    quality_score: Optional[float] = None
    liveness_score: Optional[float] = None


class AtomicRosterFrameResult(StrictModel):
    verdict: Literal[
        "MATCH", "NO_MATCH", "SPOOF_SUSPECTED", "NO_FACE", "MULTIPLE_FACES",
        "LOW_QUALITY", "INVALID_IMAGE", "MODEL_UNAVAILABLE",
    ]
    pad_passed: Optional[bool] = None
    matched_subject: Optional[str] = Field(default=None, min_length=1, max_length=128)
    confidence: Optional[FiniteFloat] = Field(default=None, ge=-1, le=1)
    margin: Optional[FiniteFloat] = Field(default=None, ge=0, le=2)
    liveness_score: Optional[FiniteFloat] = Field(default=None, ge=0, le=1)
    quality_score: Optional[FiniteFloat] = Field(default=None, ge=0, le=1)

    @model_validator(mode="after")
    def verdict_evidence_is_consistent(self):
        if self.verdict in ("MATCH", "NO_MATCH"):
            if (self.pad_passed is not True or self.confidence is None or self.margin is None
                or self.liveness_score is None or self.quality_score is None):
                raise ValueError("RECOGNITION_EVIDENCE_INVALID")
            if self.verdict == "MATCH" and self.matched_subject is None:
                raise ValueError("MATCH_IDENTITY_REQUIRED")
            if self.verdict == "NO_MATCH" and self.matched_subject is not None:
                raise ValueError("NO_MATCH_IDENTITY_FORBIDDEN")
        elif self.verdict == "SPOOF_SUSPECTED":
            if (self.pad_passed is not False or self.matched_subject is not None
                or self.confidence is not None or self.margin is not None
                or self.liveness_score is None or self.quality_score is not None):
                raise ValueError("SPOOF_EVIDENCE_INVALID")
        elif any(value is not None for value in (
            self.pad_passed, self.matched_subject, self.confidence, self.margin,
            self.liveness_score, self.quality_score,
        )):
            raise ValueError("ERROR_VERDICT_EVIDENCE_FORBIDDEN")
        return self


class AtomicRosterScanResponse(StrictModel):
    results: list[AtomicRosterFrameResult] = Field(min_length=3, max_length=3)
