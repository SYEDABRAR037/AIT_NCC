import hmac
import os
import base64
import binascii
import math
from typing import Optional

from fastapi import Depends, FastAPI, Header, HTTPException, Request
import numpy as np

from .config import (
    biometrics_enabled, expected_service_client_id, inference_mode_configured,
    local_volunteer_mode, model_artifacts_cleared, pad_artifacts_cleared,
    private_hosted_mode, service_id, service_secret,
)
from .face_pipeline import FacePipelineError, pipeline
from .gallery import score_embedding_against_gallery
from .model_identity import SFACE_DESCRIPTOR_FORMAT, SFACE_MODEL_NAME, SFACE_MODEL_VERSION, SFACE_PROVIDER_ID
from .schemas import (
    AtomicRosterFrameResult,
    AtomicRosterScanRequest,
    AtomicRosterScanResponse,
    EnrollmentAnalysisResponse,
    OneToOneRequest,
    OneToOneResponse,
    OneToOneFrameResult,
    PadResponse,
)

app = FastAPI(title="AIT NCC Internal Face Service", docs_url=None, redoc_url=None, openapi_url=None)
if private_hosted_mode() and os.getenv("FACE_SERVICE_TLS_ACTIVE") != "true":
    raise RuntimeError("PRIVATE_HOSTED_TLS_REQUIRED")
MAX_FRAME_BYTES = 2 * 1024 * 1024
MAX_BASE64_FRAME_CHARS = 4 * ((MAX_FRAME_BYTES + 2) // 3)
MAX_ONE_TO_ONE_BODY_BYTES = (3 * MAX_BASE64_FRAME_CHARS) + 4096
MAX_ROSTER_SCAN_BODY_BYTES = 16 * 1024 * 1024
SERVICE_CONTRACT_VERSION = "sface-atomic-v1"


def _zero_array(value: object) -> None:
    if isinstance(value, np.ndarray) and value.flags.writeable:
        value.fill(0)


class BiometricRequestBodyLimitMiddleware:
    """Bounds biometric request bodies before FastAPI parses JSON."""

    def __init__(self, app):
        self.app = app

    @staticmethod
    async def _reject(send, status_code: int, code: str) -> None:
        body = ('{"detail":{"code":"' + code + '"}}').encode("utf-8")
        await send({"type": "http.response.start", "status": status_code, "headers": [
            (b"content-type", b"application/json"),
            (b"content-length", str(len(body)).encode("ascii")),
        ]})
        await send({"type": "http.response.body", "body": body, "more_body": False})

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http" or scope.get("method") != "POST":
            await self.app(scope, receive, send)
            return

        request_path = scope.get("path")
        if request_path == "/verify-1-to-1":
            body_limit = MAX_ONE_TO_ONE_BODY_BYTES
        elif request_path == "/identify-roster":
            body_limit = MAX_ROSTER_SCAN_BODY_BYTES
        elif request_path == "/pad/analyze":
            body_limit = MAX_FRAME_BYTES
        else:
            await self.app(scope, receive, send)
            return

        headers = dict(scope.get("headers", []))
        raw_length = headers.get(b"content-length")
        if raw_length is not None:
            try:
                declared_length = int(raw_length)
            except (TypeError, ValueError):
                await self._reject(send, 400, "CONTENT_LENGTH_INVALID")
                return
            if declared_length < 0:
                await self._reject(send, 400, "CONTENT_LENGTH_INVALID")
                return
            if declared_length > body_limit:
                await self._reject(send, 413, "REQUEST_BODY_TOO_LARGE")
                return

        body = bytearray()
        total = 0
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            if message["type"] != "http.request":
                continue
            chunk = message.get("body", b"")
            total += len(chunk)
            if total > body_limit:
                await self._reject(send, 413, "REQUEST_BODY_TOO_LARGE")
                return
            body.extend(chunk)
            if not message.get("more_body", False):
                break

        delivered = False

        async def replay_receive():
            nonlocal delivered
            if delivered:
                return {"type": "http.disconnect"}
            delivered = True
            return {"type": "http.request", "body": bytes(body), "more_body": False}

        try:
            await self.app(scope, replay_receive, send)
        finally:
            body[:] = b"\x00" * len(body)


# Backward-compatible test import name; this middleware now limits the atomic
# roster request as well as the isolated 1:1 and PAD frame bodies.
OneToOneBodyLimitMiddleware = BiometricRequestBodyLimitMiddleware
app.add_middleware(BiometricRequestBodyLimitMiddleware)


def _cosine(left: list[float], right: list[float]) -> float:
    a = np.asarray(left, dtype=np.float32).reshape(-1)
    b = np.asarray(right, dtype=np.float32).reshape(-1)
    if a.size != 128 or b.size != 128 or not np.isfinite(a).all() or not np.isfinite(b).all():
        raise ValueError("TEMPLATE_INVALID")
    denom = float(np.linalg.norm(a) * np.linalg.norm(b))
    if denom <= 1e-8:
        raise ValueError("TEMPLATE_INVALID")
    return max(-1.0, min(1.0, float(np.dot(a, b) / denom)))


def require_service_secret(
    x_service_secret: Optional[str] = Header(default=None),
    x_service_client_id: Optional[str] = Header(default=None),
) -> None:
    expected = service_secret()
    if not expected:
        raise HTTPException(status_code=503, detail={"code": "SERVICE_AUTH_NOT_CONFIGURED"})
    if not x_service_secret or not hmac.compare_digest(x_service_secret, expected):
        raise HTTPException(status_code=401, detail={"code": "SERVICE_AUTH_REQUIRED"})
    if private_hosted_mode():
        if len(expected) < 32 or not service_id() or not expected_service_client_id():
            raise HTTPException(status_code=503, detail={"code": "SERVICE_IDENTITY_NOT_CONFIGURED"})
        expected_client = expected_service_client_id() or ""
        if not x_service_client_id or not hmac.compare_digest(x_service_client_id, expected_client):
            raise HTTPException(status_code=401, detail={"code": "SERVICE_IDENTITY_REQUIRED"})


@app.middleware("http")
async def attach_private_service_identity(request: Request, call_next):
    response = await call_next(request)
    identity = service_id()
    if private_hosted_mode() and identity:
        response.headers["x-face-service-id"] = identity
    return response


def require_processing_ready() -> None:
    if not biometrics_enabled():
        raise HTTPException(status_code=503, detail={"code": "BIOMETRICS_DISABLED"})
    if not inference_mode_configured():
        raise HTTPException(status_code=503, detail={"code": "INFERENCE_RUNTIME_MODE_REQUIRED"})
    if not model_artifacts_cleared():
        raise HTTPException(status_code=503, detail={"code": "MODEL_ARTIFACTS_NOT_CLEARED"})
    if not pad_artifacts_cleared():
        raise HTTPException(status_code=503, detail={"code": "PAD_ARTIFACTS_NOT_CLEARED"})
    try:
        pipeline.load()
    except FacePipelineError as error:
        raise HTTPException(status_code=503, detail={"code": error.code}) from error


def require_pad_processing_ready() -> None:
    if not biometrics_enabled():
        raise HTTPException(status_code=503, detail={"code": "BIOMETRICS_DISABLED"})
    if not local_volunteer_mode():
        raise HTTPException(status_code=503, detail={"code": "LOCAL_VOLUNTEER_MODE_REQUIRED"})
    if not pad_artifacts_cleared():
        raise HTTPException(status_code=503, detail={"code": "PAD_ARTIFACTS_NOT_CLEARED"})
    try:
        pipeline.load_pad_models()
    except FacePipelineError as error:
        raise HTTPException(status_code=503, detail={"code": error.code}) from error


@app.get("/health")
def health() -> dict[str, object]:
    if private_hosted_mode():
        # Private deployments use the authenticated internal health contract.
        # This legacy unauthenticated endpoint never exposes hosted readiness.
        return {"status": "disabled"}
    ready = False
    if local_volunteer_mode() and biometrics_enabled() and model_artifacts_cleared() and pad_artifacts_cleared():
        # The ready property lazily loads artifacts only behind all release gates
        # explicit local gates; it never runs inference or exposes artifact data.
        ready = pipeline.ready
    return {
        "status": "ready-local-only" if ready else "disabled",
        "biometrics_enabled": bool(local_volunteer_mode() and biometrics_enabled()),
        "model_artifacts_cleared": bool(local_volunteer_mode() and model_artifacts_cleared()),
        "model_ready": ready,
        "provider_id": SFACE_PROVIDER_ID,
        "model_name": SFACE_MODEL_NAME,
        "model_version": SFACE_MODEL_VERSION,
        "descriptor_format": SFACE_DESCRIPTOR_FORMAT,
    }


@app.get("/internal/health", dependencies=[Depends(require_service_secret)])
def internal_health() -> dict[str, str]:
    """Authenticated transport/identity check; deliberately does not load any model."""
    if not inference_mode_configured():
        raise HTTPException(status_code=503, detail={"code": "INFERENCE_RUNTIME_MODE_REQUIRED"})
    current_id = service_id()
    if not current_id:
        raise HTTPException(status_code=503, detail={"code": "SERVICE_IDENTITY_NOT_CONFIGURED"})
    return {
        "status": "available",
        "contract_version": SERVICE_CONTRACT_VERSION,
        "service_id": current_id,
    }


@app.get("/internal/ready", dependencies=[Depends(require_service_secret)])
def internal_ready() -> dict[str, object]:
    """Separate gated model readiness check; only called after backend clearances."""
    if not private_hosted_mode():
        raise HTTPException(status_code=404, detail={"code": "NOT_FOUND"})
    require_processing_ready()
    ready = pipeline.ready
    return {
        "status": "ready-private-hosted" if ready else "disabled",
        "biometrics_enabled": bool(biometrics_enabled()),
        "model_artifacts_cleared": bool(model_artifacts_cleared()),
        "model_ready": bool(ready),
        "provider_id": SFACE_PROVIDER_ID,
        "model_name": SFACE_MODEL_NAME,
        "model_version": SFACE_MODEL_VERSION,
        "descriptor_format": SFACE_DESCRIPTOR_FORMAT,
    }


@app.get("/health/pad", dependencies=[Depends(require_service_secret)])
def pad_health() -> dict[str, object]:
    enabled = local_volunteer_mode() and biometrics_enabled()
    cleared = enabled and pad_artifacts_cleared()
    ready = False
    if cleared:
        try:
            pipeline.load_pad_models()
            ready = True
        except FacePipelineError:
            ready = False
    return {
        "status": "ready-local-pad-only" if ready else "disabled",
        "pad_enabled": enabled,
        "pad_artifacts_cleared": bool(cleared),
        "pad_model_ready": ready,
    }


@app.post("/pad/analyze", response_model=PadResponse, dependencies=[Depends(require_service_secret)])
async def analyze_pad(request: Request, x_face_box: Optional[str] = Header(default=None)) -> PadResponse:
    """Run only the two MiniFASNet PAD models on a frame and server-detected face box."""
    require_pad_processing_ready()
    if request.headers.get("content-type", "").split(";", 1)[0].lower() != "image/jpeg":
        raise HTTPException(status_code=415, detail={"code": "JPEG_REQUIRED"})
    try:
        values = [float(value) for value in (x_face_box or "").split(",")]
        if len(values) != 4 or not all(math.isfinite(value) for value in values):
            raise ValueError("box")
    except (TypeError, ValueError):
        raise HTTPException(status_code=422, detail={"code": "FACE_BOX_INVALID"})
    body = await request.body()
    if not body or len(body) > MAX_FRAME_BYTES:
        raise HTTPException(status_code=413, detail={"code": "FRAME_SIZE_INVALID"})
    try:
        result = pipeline.process_pad(body, tuple(values))
    except FacePipelineError as error:
        request_errors = {"IMAGE_DECODE_FAILED", "FRAME_DIMENSIONS_INVALID", "FACE_BOX_INVALID", "FACE_QUALITY_FAILED"}
        if error.code in request_errors:
            raise HTTPException(status_code=422, detail={"code": error.code}) from error
        raise HTTPException(status_code=503, detail={"code": error.code}) from error
    pad = result["pad"]
    return PadResponse(
        live=pad["live"], score=pad["score"], model_votes=pad["modelVotes"],
        quality_score=result["quality"]["score"],
    )


@app.post("/enroll/analyze", response_model=EnrollmentAnalysisResponse, dependencies=[Depends(require_service_secret)])
async def analyze_enrollment(request: Request) -> EnrollmentAnalysisResponse:
    require_processing_ready()
    if request.headers.get("content-type", "").split(";", 1)[0].lower() != "image/jpeg":
        raise HTTPException(status_code=415, detail={"code": "JPEG_REQUIRED"})
    body = await request.body()
    if not body or len(body) > MAX_FRAME_BYTES:
        raise HTTPException(status_code=413, detail={"code": "FRAME_SIZE_INVALID"})
    try:
        result = pipeline.process(body)
    except FacePipelineError as error:
        request_errors = {"NO_FACE", "MULTIPLE_FACES", "FACE_QUALITY_FAILED", "IMAGE_DECODE_FAILED", "FRAME_DIMENSIONS_INVALID"}
        verdict = error.code if error.code in request_errors else "MODEL_UNAVAILABLE"
        status_code = 422 if error.code in request_errors else 503
        raise HTTPException(status_code=status_code, detail={"code": error.code}) from error
    metadata = {
        "provider_id": SFACE_PROVIDER_ID,
        "model_name": SFACE_MODEL_NAME,
        "model_version": SFACE_MODEL_VERSION,
        "descriptor_format": SFACE_DESCRIPTOR_FORMAT,
    }
    if not result["pad"]["live"]:
        return EnrollmentAnalysisResponse(
            verdict="LIVENESS_FAILED", embedding=None, quality_score=None,
            liveness_score=result["pad"]["score"], **metadata,
        )
    return EnrollmentAnalysisResponse(
        verdict="MATCH",
        embedding=result["embedding"],
        quality_score=result["quality"]["score"],
        liveness_score=result["pad"]["score"],
        **metadata,
    )


def _atomic_roster_scan(payload: AtomicRosterScanRequest) -> AtomicRosterScanResponse:
    """Process a complete roster scan without retaining gallery or frame state."""
    raw_frames: list[bytearray] = []
    response_results: list[AtomicRosterFrameResult] = []
    returned_descriptors: list[list[float]] = []
    probe_vectors: list[np.ndarray] = []
    try:
        min_match = float(os.getenv("MATCH_MIN", "0.45"))
        min_margin = float(os.getenv("MARGIN_MIN", "0.08"))
        if not (0.0 < min_match < 1.0 and 0.0 <= min_margin < 1.0):
            raise HTTPException(status_code=503, detail={"code": "MATCH_THRESHOLD_CONFIG_INVALID"})

        for template in payload.gallery:
            vector = np.asarray(template.embedding, dtype=np.float32)
            if vector.shape != (128,) or not np.isfinite(vector).all() or float(np.linalg.norm(vector)) <= 1e-8:
                _zero_array(vector)
                raise HTTPException(status_code=422, detail={"code": "GALLERY_TEMPLATE_INVALID"})
            _zero_array(vector)

        for encoded in payload.frames:
            try:
                frame = bytearray(base64.b64decode(encoded, validate=True))
            except (ValueError, binascii.Error) as error:
                raise HTTPException(status_code=422, detail={"code": "FRAME_ENCODING_INVALID"}) from error
            if not frame or len(frame) > MAX_FRAME_BYTES:
                frame[:] = b"\x00" * len(frame)
                raise HTTPException(status_code=413, detail={"code": "FRAME_SIZE_INVALID"})
            raw_frames.append(frame)

            try:
                processed = pipeline.process(frame)
            except FacePipelineError as error:
                mapping = {
                    "NO_FACE": "NO_FACE",
                    "MULTIPLE_FACES": "MULTIPLE_FACES",
                    "FACE_QUALITY_FAILED": "LOW_QUALITY",
                    "IMAGE_DECODE_FAILED": "INVALID_IMAGE",
                    "FRAME_DIMENSIONS_INVALID": "INVALID_IMAGE",
                }
                response_results.append(AtomicRosterFrameResult(verdict=mapping.get(error.code, "MODEL_UNAVAILABLE")))
                continue
            except Exception:
                response_results.append(AtomicRosterFrameResult(verdict="MODEL_UNAVAILABLE"))
                continue

            if not isinstance(processed, dict):
                response_results.append(AtomicRosterFrameResult(verdict="MODEL_UNAVAILABLE"))
                continue
            descriptor = processed.get("embedding")
            if isinstance(descriptor, list):
                returned_descriptors.append(descriptor)
            pad = processed.get("pad")
            pad_score = pad.get("score") if isinstance(pad, dict) else None
            pad_live = pad.get("live") if isinstance(pad, dict) else None
            if (not isinstance(pad_live, bool) or not isinstance(pad_score, (int, float))
                or isinstance(pad_score, bool) or not math.isfinite(pad_score) or not 0 <= pad_score <= 1):
                response_results.append(AtomicRosterFrameResult(verdict="MODEL_UNAVAILABLE"))
                continue
            if not pad_live:
                response_results.append(AtomicRosterFrameResult(
                    verdict="SPOOF_SUSPECTED", pad_passed=False, liveness_score=float(pad_score),
                ))
                continue

            quality = processed.get("quality")
            quality_score = quality.get("score") if isinstance(quality, dict) else None
            if (not isinstance(quality_score, (int, float)) or isinstance(quality_score, bool)
                or not math.isfinite(quality_score) or not 0 <= quality_score <= 1
                or not isinstance(descriptor, list) or len(descriptor) != 128):
                response_results.append(AtomicRosterFrameResult(verdict="MODEL_UNAVAILABLE"))
                continue
            try:
                probe = np.asarray(descriptor, dtype=np.float32)
            except (TypeError, ValueError, OverflowError):
                response_results.append(AtomicRosterFrameResult(verdict="MODEL_UNAVAILABLE"))
                continue
            probe_vectors.append(probe)
            if probe.shape != (128,) or not np.isfinite(probe).all() or float(np.linalg.norm(probe)) <= 1e-8:
                response_results.append(AtomicRosterFrameResult(verdict="MODEL_UNAVAILABLE"))
                continue
            try:
                best_subject, best_score, margin = score_embedding_against_gallery(probe, payload.gallery)
            except Exception:
                response_results.append(AtomicRosterFrameResult(verdict="MODEL_UNAVAILABLE"))
                continue
            matched = best_score >= min_match and margin >= min_margin
            response_results.append(AtomicRosterFrameResult(
                verdict="MATCH" if matched else "NO_MATCH",
                pad_passed=True,
                matched_subject=best_subject if matched else None,
                confidence=best_score,
                margin=margin,
                liveness_score=float(pad_score),
                quality_score=float(quality_score),
            ))

        if len(response_results) != 3:
            raise HTTPException(status_code=503, detail={"code": "ROSTER_SCAN_RESULT_INVALID"})
        return AtomicRosterScanResponse(results=response_results)
    finally:
        for frame in raw_frames:
            frame[:] = b"\x00" * len(frame)
        for probe in probe_vectors:
            _zero_array(probe)
        for descriptor in returned_descriptors:
            descriptor[:] = [0.0] * len(descriptor)
        for template in payload.gallery:
            template.embedding[:] = [0.0] * len(template.embedding)
        for index in range(len(payload.frames)):
            payload.frames[index] = ""


@app.post("/identify-roster", response_model=AtomicRosterScanResponse, dependencies=[Depends(require_service_secret)])
def identify_roster(payload: AtomicRosterScanRequest) -> AtomicRosterScanResponse:
    """Atomically identify three frames against this request's bounded roster."""
    require_processing_ready()
    return _atomic_roster_scan(payload)


@app.post("/verify-1-to-1", response_model=OneToOneResponse, dependencies=[Depends(require_service_secret)])
async def verify_one_to_one(payload: OneToOneRequest) -> OneToOneResponse:
    """Verify three independent frames against exactly one caller-selected template."""
    require_processing_ready()
    if len(payload.template) != 128 or not all(math.isfinite(value) for value in payload.template):
        raise HTTPException(status_code=422, detail={"code": "TEMPLATE_INVALID"})
    try:
        _cosine(payload.template, payload.template)
    except ValueError as error:
        raise HTTPException(status_code=422, detail={"code": "TEMPLATE_INVALID"}) from error
    threshold = float(os.getenv("MATCH_MIN", "0.45"))
    if not (0.0 < threshold < 1.0):
        raise HTTPException(status_code=503, detail={"code": "MATCH_THRESHOLD_CONFIG_INVALID"})

    results = []
    for encoded in payload.frames:
        try:
            frame = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error) as error:
            raise HTTPException(status_code=422, detail={"code": "FRAME_ENCODING_INVALID"}) from error
        if not frame or len(frame) > MAX_FRAME_BYTES:
            raise HTTPException(status_code=413, detail={"code": "FRAME_SIZE_INVALID"})
        try:
            processed = pipeline.process(frame)
        except FacePipelineError as error:
            mapping = {
                "NO_FACE": "NO_FACE",
                "MULTIPLE_FACES": "MULTIPLE_FACES",
                "FACE_QUALITY_FAILED": "LOW_QUALITY",
                "IMAGE_DECODE_FAILED": "INVALID_IMAGE",
                "FRAME_DIMENSIONS_INVALID": "INVALID_IMAGE",
            }
            verdict = mapping.get(error.code, "MODEL_UNAVAILABLE")
            results.append(OneToOneFrameResult(verdict=verdict))
            continue
        except Exception:
            results.append(OneToOneFrameResult(verdict="MODEL_UNAVAILABLE"))
            continue
        pad = processed.get("pad") or {}
        pad_score = pad.get("score")
        quality_score = (processed.get("quality") or {}).get("score")
        if (not isinstance(pad.get("live"), bool)
            or not isinstance(pad_score, (int, float)) or isinstance(pad_score, bool)
            or not math.isfinite(pad_score) or not 0 <= pad_score <= 1):
            results.append(OneToOneFrameResult(verdict="MODEL_UNAVAILABLE"))
            continue
        if not pad["live"]:
            results.append(OneToOneFrameResult(verdict="SPOOF_SUSPECTED", pad_passed=False, liveness_score=pad_score))
            continue
        if (not isinstance(quality_score, (int, float)) or isinstance(quality_score, bool)
            or not math.isfinite(quality_score) or not 0 <= quality_score <= 1):
            results.append(OneToOneFrameResult(verdict="MODEL_UNAVAILABLE"))
            continue
        try:
            score = _cosine(processed["embedding"], payload.template)
        except (KeyError, TypeError, ValueError) as error:
            raise HTTPException(status_code=503, detail={"code": "RECOGNITION_RESULT_INVALID"}) from error
        results.append(OneToOneFrameResult(
            verdict="MATCH" if score >= threshold else "NO_MATCH",
            pad_passed=True,
            confidence=score,
            liveness_score=pad_score,
            quality_score=quality_score,
        ))
    return OneToOneResponse(results=results)
