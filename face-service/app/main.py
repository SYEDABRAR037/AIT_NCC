import hmac
import os
from typing import Optional

from fastapi import Depends, FastAPI, Header, HTTPException, Request, Response, status
import numpy as np

from .config import biometrics_enabled, local_volunteer_mode, model_artifacts_cleared, service_secret
from .face_pipeline import FacePipelineError, pipeline
from .gallery import galleries
from .schemas import GalleryRequest, GalleryResponse, VerdictResponse

app = FastAPI(title="AIT NCC Internal Face Service", docs_url=None, redoc_url=None, openapi_url=None)
MAX_FRAME_BYTES = 2 * 1024 * 1024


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


@app.get("/health")
def health() -> dict[str, object]:
    ready = False
    if local_volunteer_mode() and biometrics_enabled() and model_artifacts_cleared():
        ready = pipeline.ready
    return {
        "status": "ready-local-only" if ready else "disabled",
        "biometrics_enabled": bool(local_volunteer_mode() and biometrics_enabled()),
        "model_artifacts_cleared": bool(local_volunteer_mode() and model_artifacts_cleared()),
        "model_ready": ready,
    }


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
        return VerdictResponse(verdict="LIVENESS_FAILED", message="Passive liveness checks did not pass.",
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
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@app.post("/sessions/{session_id}/verify", response_model=VerdictResponse, dependencies=[Depends(require_service_secret)])
async def verify_frame(session_id: str, request: Request) -> VerdictResponse:
    require_processing_ready()
    gallery = galleries.get(session_id)
    if gallery is None or not gallery.templates:
        return VerdictResponse(verdict="GALLERY_EMPTY", message="The temporary session gallery is empty or expired.")
    if request.headers.get("content-type", "").split(";", 1)[0].lower() != "image/jpeg":
        raise HTTPException(status_code=415, detail={"code": "JPEG_REQUIRED"})
    body = await request.body()
    if not body or len(body) > MAX_FRAME_BYTES:
        raise HTTPException(status_code=413, detail={"code": "FRAME_SIZE_INVALID"})
    try:
        result = pipeline.process(body)
    except FacePipelineError as error:
        if error.code == "NO_FACE":
            return VerdictResponse(verdict="NO_FACE", message="No face was detected.")
        if error.code == "MULTIPLE_FACES":
            return VerdictResponse(verdict="MULTIPLE_FACES", message="More than one face was detected.")
        if error.code in {"FACE_QUALITY_FAILED", "FACE_TOO_DARK", "FACE_TOO_FAR", "FACE_BLURRY", "FACE_TOO_BRIGHT"}:
            details = error.diagnostics
            messages = {
                "FACE_TOO_DARK": "The face is too dark; move to brighter, even lighting.",
                "FACE_TOO_FAR": "The face is too small; move closer to the camera.",
                "FACE_BLURRY": "The face image is blurry; hold still and let the camera focus.",
                "FACE_TOO_BRIGHT": "The face is overexposed; move away from direct light or glare.",
            }
            return VerdictResponse(verdict="LOW_QUALITY", message=messages.get(error.code, "Face image quality is too low."),
                face_width_px=details.get("face_width_px"), face_height_px=details.get("face_height_px"),
                blur_metric=details.get("blur_metric"), mean_brightness=details.get("mean_brightness"),
                background_brightness=details.get("background_brightness"), face_area_ratio=details.get("face_area_ratio"))
        raise HTTPException(status_code=503, detail={"code": error.code}) from error
    if not result["pad"]["live"]:
        return VerdictResponse(verdict="SPOOF_SUSPECTED", message="Passive liveness checks did not pass.", liveness_score=result["pad"]["score"], detection_score=result["face"]["detectorScore"], face_width_px=result["face"]["width"], face_height_px=result["face"]["height"], blur_metric=result["quality"]["blurVariance"])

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
        return VerdictResponse(verdict="NO_MATCH", message="No unambiguous eligible-roster identity match.", confidence=best_score, margin=margin, liveness_score=result["pad"]["score"], detection_score=result["face"]["detectorScore"], face_width_px=result["face"]["width"], face_height_px=result["face"]["height"], blur_metric=result["quality"]["blurVariance"])
    return VerdictResponse(verdict="MATCH", message="A unique eligible-roster identity matched locally.", matched_subject=best_subject, confidence=best_score, margin=margin, liveness_score=result["pad"]["score"], detection_score=result["face"]["detectorScore"], face_width_px=result["face"]["width"], face_height_px=result["face"]["height"], blur_metric=result["quality"]["blurVariance"])
