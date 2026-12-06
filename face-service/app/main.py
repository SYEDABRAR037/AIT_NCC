import hmac
import os
from typing import Optional

from fastapi import Depends, FastAPI, Header, HTTPException, Request, Response, status
import numpy as np

from .config import biometrics_enabled, local_volunteer_mode, model_artifacts_cleared, service_secret
from .face_pipeline import FacePipelineError, enrollment_quality_min, pipeline
from .gallery import galleries
from .schemas import GalleryRequest, GalleryResponse, VerdictResponse
from .active_liveness import ActiveLivenessError, active_challenges
from .blink_detector import BlinkDetectorError, blink_detector

app = FastAPI(title="AIT NCC Internal Face Service", docs_url=None, redoc_url=None, openapi_url=None)
MAX_FRAME_BYTES = 2 * 1024 * 1024


def active_liveness_mode() -> str:
    # Local volunteer scans default to passive PAD only; active challenges can
    # be opted in. Outside local mode, retain blink as the fail-closed default.
    default_mode = "off" if local_volunteer_mode() else "blink"
    mode = os.getenv("ACTIVE_LIVENESS", default_mode).strip().lower()
    if mode not in {"blink", "random", "off"}:
        raise HTTPException(status_code=503, detail={"code": "ACTIVE_LIVENESS_CONFIG_INVALID"})
    return mode


def require_service_secret(x_service_secret: Optional[str] = Header(default=None)) -> None:
    expected = service_secret()
    if not expected:
        raise HTTPException(status_code=503, detail={"code": "SERVICE_AUTH_NOT_CONFIGURED"})
    if not x_service_secret or not hmac.compare_digest(x_service_secret, expected):
        raise HTTPException(status_code=401, detail={"code": "SERVICE_AUTH_REQUIRED"})


def require_processing_ready() -> None:
    if not biometrics_enabled():
        raise HTTPException(status_code=503, detail={"code": "BIOMETRICS_DISABLED"})
    if not local_volunteer_mode():
        raise HTTPException(status_code=503, detail={"code": "LOCAL_VOLUNTEER_MODE_REQUIRED"})
    if not model_artifacts_cleared():
        raise HTTPException(status_code=503, detail={"code": "MODEL_ARTIFACTS_NOT_CLEARED"})
    try:
        pipeline.load()
    except FacePipelineError as error:
        raise HTTPException(status_code=503, detail={"code": error.code}) from error
    if active_liveness_mode() != "off" and not blink_detector.ready:
        raise HTTPException(status_code=503, detail={"code": "ACTIVE_LIVENESS_UNAVAILABLE"})


@app.get("/health")
def health() -> dict[str, object]:
    model_ready = False
    if local_volunteer_mode() and biometrics_enabled() and model_artifacts_cleared():
        model_ready = pipeline.ready
    active_ready = bool(model_ready and (active_liveness_mode() == "off" or blink_detector.ready))
    return {
        "status": "ready-local-only" if active_ready else "disabled",
        "biometrics_enabled": bool(local_volunteer_mode() and biometrics_enabled()),
        "model_artifacts_cleared": bool(local_volunteer_mode() and model_artifacts_cleared()),
        "model_ready": model_ready,
        "active_liveness_mode": active_liveness_mode(),
        "active_liveness_ready": active_ready,
    }


async def _read_frame(request: Request) -> bytes:
    if request.headers.get("content-type", "").split(";", 1)[0].lower() != "image/jpeg":
        raise HTTPException(status_code=415, detail={"code": "JPEG_REQUIRED"})
    body = await request.body()
    if not body or len(body) > MAX_FRAME_BYTES:
        raise HTTPException(status_code=413, detail={"code": "FRAME_SIZE_INVALID"})
    return body


def _process_live_frame(frame: bytes, require_frontal: bool = True) -> dict[str, object]:
    try:
        result = pipeline.process(frame)
    except FacePipelineError as error:
        raise HTTPException(status_code=422, detail={"code": error.code, "diagnostics": {"verdict": error.code, **error.diagnostics}}) from error
    if not result["pad"]["live"]:
        raise HTTPException(status_code=422, detail={"code": "SPOOF_SUSPECTED", "diagnostics": _safe_frame_diagnostics(result, "SPOOF_SUSPECTED")})
    if require_frontal and result["pose"]["pose"] != "FRONT":
        raise HTTPException(status_code=422, detail={"code": "FACE_NOT_CENTERED", "diagnostics": _safe_frame_diagnostics(result, "FACE_NOT_CENTERED")})
    face = result["face"]
    if not (0.30 <= face["centerXRatio"] <= 0.70 and 0.25 <= face["centerYRatio"] <= 0.75):
        raise HTTPException(status_code=422, detail={"code": "FACE_NOT_CENTERED", "diagnostics": _safe_frame_diagnostics(result, "FACE_NOT_CENTERED")})
    return result


def _safe_frame_diagnostics(result: dict[str, object], verdict: str, blink_state: str = "NOT_STARTED") -> dict[str, object]:
    """Allowlisted numeric/frame state only. Never return embeddings, landmarks, or images."""
    face = result.get("face", {})
    quality = result.get("quality", {})
    pad = result.get("pad", {})
    return {
        "verdict": verdict,
        "detection_score": face.get("detectorScore"),
        "face_width_px": face.get("width"),
        "face_height_px": face.get("height"),
        "blur_metric": quality.get("blurVariance"),
        "quality_score": quality.get("score"),
        "mean_brightness": quality.get("meanBrightness"),
        "background_brightness": quality.get("backgroundBrightness"),
        "liveness_score": pad.get("score"),
        "blink_state": blink_state,
    }


@app.post("/sessions/{session_id}/active-liveness/start", dependencies=[Depends(require_service_secret)])
async def start_active_liveness(session_id: str, request: Request) -> dict[str, object]:
    require_processing_ready()
    mode = active_liveness_mode()
    if mode == "off":
        return {"challengeId": None, "action": "OFF", "windowMs": 0}
    gallery = galleries.get(session_id)
    if gallery is None or not gallery.templates:
        raise HTTPException(status_code=422, detail={"code": "GALLERY_EMPTY"})
    frame = await _read_frame(request)
    result = _process_live_frame(frame)
    ears = None
    if mode == "blink" or mode == "random":
        try:
            ears = blink_detector.eye_ratios(frame)
        except BlinkDetectorError as error:
            code = str(error) if str(error) in {"MULTIPLE_FACES", "NO_FACE"} else "ACTIVE_LIVENESS_UNAVAILABLE"
            raise HTTPException(status_code=422, detail={"code": code, "diagnostics": _safe_frame_diagnostics(result, code)}) from error
    try:
        challenge = active_challenges.start(session_id, mode, result["embedding"], result["pose"]["pose_yaw"], ears)
    except ActiveLivenessError as error:
        raise HTTPException(status_code=422, detail={"code": error.code, "diagnostics": _safe_frame_diagnostics(result, error.code)}) from error
    return {"challengeId": challenge.challenge_id, "action": challenge.action, "windowMs": 2000,
            "diagnostics": _safe_frame_diagnostics(result, "CHALLENGE_STARTED", "PROMPTED")}


@app.post("/sessions/{session_id}/active-liveness/{challenge_id}/frame", dependencies=[Depends(require_service_secret)])
async def observe_active_liveness(session_id: str, challenge_id: str, request: Request) -> dict[str, object]:
    require_processing_ready()
    frame = await _read_frame(request)
    try:
        action = active_challenges.get_action(session_id, challenge_id)
    except ActiveLivenessError as error:
        raise HTTPException(status_code=422, detail={"code": error.code}) from error
    result = _process_live_frame(frame, require_frontal=action == "BLINK")
    ears = None
    if challenge_id and active_liveness_mode() != "off":
        try:
            ears = blink_detector.eye_ratios(frame)
        except BlinkDetectorError as error:
            code = str(error) if str(error) in {"MULTIPLE_FACES", "NO_FACE"} else "ACTIVE_LIVENESS_UNAVAILABLE"
            raise HTTPException(status_code=422, detail={"code": code, "diagnostics": _safe_frame_diagnostics(result, code, "WAITING_FOR_BLINK")}) from error
    try:
        state = active_challenges.observe(session_id, challenge_id, result["embedding"], result["pad"]["live"],
            ears[0] if ears else None, ears[1] if ears else None, result["pose"]["pose_yaw"])
    except ActiveLivenessError as error:
        raise HTTPException(status_code=422, detail={"code": error.code, "diagnostics": _safe_frame_diagnostics(result, error.code, error.code)}) from error
    return {"state": state, "diagnostics": _safe_frame_diagnostics(result, "CHALLENGE_FRAME", state)}


@app.post("/enroll/analyze", dependencies=[Depends(require_service_secret)])
async def analyze_enrollment(request: Request) -> VerdictResponse:
    require_processing_ready()
    if request.headers.get("content-type", "").split(";", 1)[0].lower() != "image/jpeg":
        raise HTTPException(status_code=415, detail={"code": "JPEG_REQUIRED"})
    body = await request.body()
    if not body or len(body) > MAX_FRAME_BYTES:
        raise HTTPException(status_code=413, detail={"code": "FRAME_SIZE_INVALID"})
    try:
        result = pipeline.process(body)
    except FacePipelineError as error:
        request_errors = {"NO_FACE", "MULTIPLE_FACES", "FACE_QUALITY_FAILED", "FACE_TOO_DARK", "FACE_BACKLIT", "FACE_TOO_FAR", "FACE_BLURRY", "FACE_TOO_BRIGHT", "IMAGE_DECODE_FAILED", "FRAME_DIMENSIONS_INVALID"}
        verdict = error.code if error.code in request_errors else "MODEL_UNAVAILABLE"
        status_code = 422 if error.code in request_errors else 503
        raise HTTPException(status_code=status_code, detail={"code": error.code, "diagnostics": error.diagnostics}) from error
    if not result["pad"]["live"]:
        return VerdictResponse(verdict="LIVENESS_FAILED", reason_code="SPOOF_SUSPECTED", message="Passive liveness checks did not pass.",
            liveness_score=result["pad"]["score"], detection_score=result["face"]["detectorScore"],
            face_width_px=result["face"]["width"], face_height_px=result["face"]["height"],
            blur_metric=result["quality"]["blurVariance"], quality_score=result["quality"]["score"],
            mean_brightness=result["quality"]["meanBrightness"], background_brightness=result["quality"].get("backgroundBrightness"), face_area_ratio=result["quality"]["faceAreaRatio"],
            pose=result["pose"]["pose"], pose_yaw=result["pose"]["pose_yaw"], pose_pitch=result["pose"]["pose_pitch"])
    try:
        quality_floor = enrollment_quality_min()
    except FacePipelineError as error:
        raise HTTPException(status_code=503, detail={"code": error.code}) from error
    if result["quality"]["score"] < quality_floor:
        return VerdictResponse(verdict="LOW_QUALITY", reason_code="FACE_QUALITY_SCORE_LOW", message="Sample quality is too low. Re-enroll in better light and hold still.",
            liveness_score=result["pad"]["score"], detection_score=result["face"]["detectorScore"],
            face_width_px=result["face"]["width"], face_height_px=result["face"]["height"],
            blur_metric=result["quality"]["blurVariance"], quality_score=result["quality"]["score"],
            mean_brightness=result["quality"]["meanBrightness"], background_brightness=result["quality"].get("backgroundBrightness"), face_area_ratio=result["quality"]["faceAreaRatio"],
            pose=result["pose"]["pose"], pose_yaw=result["pose"]["pose_yaw"], pose_pitch=result["pose"]["pose_pitch"])
    return VerdictResponse(
        verdict="MATCH",
        message="One face passed image quality and local PAD checks.",
        embedding=result["embedding"],
        quality_score=result["quality"]["score"],
        liveness_score=result["pad"]["score"],
        detection_score=result["face"]["detectorScore"],
        face_width_px=result["face"]["width"],
        face_height_px=result["face"]["height"],
        blur_metric=result["quality"]["blurVariance"],
        mean_brightness=result["quality"]["meanBrightness"],
        background_brightness=result["quality"].get("backgroundBrightness"),
        face_area_ratio=result["quality"]["faceAreaRatio"],
        pose=result["pose"]["pose"],
        pose_yaw=result["pose"]["pose_yaw"],
        pose_pitch=result["pose"]["pose_pitch"],
    )


@app.post("/sessions/{session_id}/gallery", response_model=GalleryResponse, dependencies=[Depends(require_service_secret)])
def replace_gallery(session_id: str, payload: GalleryRequest) -> GalleryResponse:
    require_processing_ready()
    expires_at = galleries.replace(session_id, payload.templates, payload.expires_in_seconds)
    return GalleryResponse(session_id=session_id, template_count=len(payload.templates), expires_at_epoch=int(expires_at))


@app.delete("/sessions/{session_id}/gallery", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_service_secret)])
def delete_gallery(session_id: str) -> Response:
    galleries.delete(session_id)
    active_challenges.delete_session(session_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@app.post("/sessions/{session_id}/verify", response_model=VerdictResponse, dependencies=[Depends(require_service_secret)])
async def verify_frame(session_id: str, request: Request) -> VerdictResponse:
    require_processing_ready()
    gallery = galleries.get(session_id)
    if gallery is None or not gallery.templates:
        return VerdictResponse(verdict="GALLERY_EMPTY", message="The temporary session gallery is empty or expired.")
    body = await _read_frame(request)
    try:
        result = pipeline.process(body)
    except FacePipelineError as error:
        if error.code == "NO_FACE":
            return VerdictResponse(verdict="NO_FACE", reason_code="NO_FACE", message="No face was detected.")
        if error.code == "MULTIPLE_FACES":
            return VerdictResponse(verdict="MULTIPLE_FACES", reason_code="MULTIPLE_FACES", message="More than one face was detected.")
        if error.code in {"FACE_QUALITY_FAILED", "FACE_TOO_DARK", "FACE_TOO_FAR", "FACE_BLURRY", "FACE_TOO_BRIGHT"}:
            details = error.diagnostics
            messages = {
                "FACE_TOO_DARK": "The face is too dark; move to brighter, even lighting.",
                "FACE_TOO_FAR": "The face is too small; move closer to the camera.",
                "FACE_BLURRY": "The face image is blurry; hold still and let the camera focus.",
                "FACE_TOO_BRIGHT": "The face is overexposed; move away from direct light or glare.",
            }
            return VerdictResponse(verdict="LOW_QUALITY", message=messages.get(error.code, "Face image quality is too low."),
                reason_code=error.code, detection_score=details.get("detection_score"),
                face_width_px=details.get("face_width_px"), face_height_px=details.get("face_height_px"),
                blur_metric=details.get("blur_metric"), mean_brightness=details.get("mean_brightness"),
                background_brightness=details.get("background_brightness"), face_area_ratio=details.get("face_area_ratio"))
        raise HTTPException(status_code=503, detail={"code": error.code}) from error
    if result["pose"]["pose"] != "FRONT" or not (0.30 <= result["face"]["centerXRatio"] <= 0.70 and 0.25 <= result["face"]["centerYRatio"] <= 0.75):
        return VerdictResponse(verdict="LOW_QUALITY", reason_code="FACE_NOT_CENTERED", message="Keep one face centered and looking toward the camera.", detection_score=result["face"]["detectorScore"], face_width_px=result["face"]["width"], face_height_px=result["face"]["height"], blur_metric=result["quality"]["blurVariance"], liveness_score=result["pad"]["score"])
    if not result["pad"]["live"]:
        return VerdictResponse(verdict="SPOOF_SUSPECTED", reason_code="SPOOF_SUSPECTED", message="Passive liveness checks did not pass.", liveness_score=result["pad"]["score"], detection_score=result["face"]["detectorScore"], face_width_px=result["face"]["width"], face_height_px=result["face"]["height"], blur_metric=result["quality"]["blurVariance"])

    mode = active_liveness_mode()
    challenge_id = request.headers.get("x-active-challenge-id")
    if mode != "off" and not challenge_id:
        raise HTTPException(status_code=422, detail={"code": "ACTIVE_CHALLENGE_REQUIRED"})
    if mode == "off" and challenge_id:
        raise HTTPException(status_code=422, detail={"code": "ACTIVE_LIVENESS_DISABLED"})

    gallery = galleries.get(session_id)
    if gallery is None or not gallery.templates:
        return VerdictResponse(verdict="GALLERY_EMPTY", message="The temporary session gallery is empty or expired.")
    probe = np.asarray(result["embedding"], dtype=np.float32)
    scores = []
    for row in gallery.templates:
        candidate = np.asarray(row.embedding, dtype=np.float32)
        denom = float(np.linalg.norm(probe) * np.linalg.norm(candidate))
        score = float(np.dot(probe, candidate) / denom) if denom > 1e-8 else -1.0
        scores.append((score, row.cadet_id))
    scores.sort(reverse=True)
    best_score, best_subject = scores[0]
    margin = best_score - (scores[1][0] if len(scores) > 1 else -1.0)
    min_match = float(os.getenv("MATCH_MIN", "0.45"))
    min_margin = float(os.getenv("MARGIN_MIN", "0.08"))
    if not (0.0 < min_match < 1.0 and 0.0 <= min_margin < 1.0):
        raise HTTPException(status_code=503, detail={"code": "MATCH_THRESHOLD_CONFIG_INVALID"})
    if best_score < min_match or margin < min_margin:
        if challenge_id:
            try: active_challenges.bind_scan_frame(session_id, challenge_id, result["embedding"], None)
            except ActiveLivenessError as error: raise HTTPException(status_code=422, detail={"code": error.code}) from error
        reason_code = "MATCH_SCORE_LOW" if best_score < min_match else "MATCH_MARGIN_LOW"
        message = "Match score is below the configured minimum." if reason_code == "MATCH_SCORE_LOW" else "Match is ambiguous because the score margin is below the configured minimum."
        return VerdictResponse(verdict="NO_MATCH", reason_code=reason_code, message=message, confidence=best_score, margin=margin, liveness_score=result["pad"]["score"], detection_score=result["face"]["detectorScore"], face_width_px=result["face"]["width"], face_height_px=result["face"]["height"], blur_metric=result["quality"]["blurVariance"])
    if challenge_id:
        try: active_challenges.bind_scan_frame(session_id, challenge_id, result["embedding"], best_subject)
        except ActiveLivenessError as error: raise HTTPException(status_code=422, detail={"code": error.code}) from error
    return VerdictResponse(verdict="MATCH", message="A unique eligible-roster identity matched locally.", matched_subject=best_subject, confidence=best_score, margin=margin, liveness_score=result["pad"]["score"], detection_score=result["face"]["detectorScore"], face_width_px=result["face"]["width"], face_height_px=result["face"]["height"], blur_metric=result["quality"]["blurVariance"])
