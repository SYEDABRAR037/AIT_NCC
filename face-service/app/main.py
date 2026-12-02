import hmac
import os
import time
from typing import Optional

from fastapi import Depends, FastAPI, Header, HTTPException, Request, Response, status

from .config import biometrics_enabled, model_artifacts_cleared, service_secret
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
    if not model_artifacts_cleared():
        raise HTTPException(status_code=503, detail={"code": "MODEL_ARTIFACTS_NOT_CLEARED"})
    # No recognition/PAD artifacts or inference adapters are integrated until
    # exact weights, provenance, rights, and evaluation are cleared.
    raise HTTPException(status_code=503, detail={"code": "MODEL_UNAVAILABLE"})


@app.get("/health")
def health() -> dict[str, object]:
    return {
        "status": "disabled" if not biometrics_enabled() else "unavailable",
        "biometrics_enabled": biometrics_enabled(),
        "model_artifacts_cleared": model_artifacts_cleared(),
        "model_ready": False,
    }


@app.post("/enroll/analyze", dependencies=[Depends(require_service_secret)])
async def analyze_enrollment(request: Request) -> VerdictResponse:
    require_processing_ready()
    if request.headers.get("content-type", "").split(";", 1)[0].lower() != "image/jpeg":
        raise HTTPException(status_code=415, detail={"code": "JPEG_REQUIRED"})
    body = await request.body()
    if not body or len(body) > MAX_FRAME_BYTES:
        raise HTTPException(status_code=413, detail={"code": "FRAME_SIZE_INVALID"})
    return VerdictResponse(verdict="MODEL_UNAVAILABLE", message="Approved detector, recognition, and PAD models are unavailable.")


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
    return VerdictResponse(verdict="MODEL_UNAVAILABLE", message="Approved detector, recognition, and PAD models are unavailable.")
