import os
import re
import stat
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional


def biometrics_enabled() -> bool:
    return os.getenv("BIOMETRICS_ENABLED", "false").strip().lower() == "true"


def model_artifacts_cleared() -> bool:
    # This is a separate, manually reviewed deployment gate. A downloaded model
    # or caller-supplied flag cannot create clearance by itself.
    return os.getenv("FACE_MODEL_ARTIFACTS_CLEARED", "false").strip().lower() == "true"


def pad_artifacts_cleared() -> bool:
    # This gate is independent of downloading/converting local PAD checkpoints.
    return os.getenv("PAD_MODEL_ARTIFACTS_CLEARED", "false").strip().lower() == "true"


def local_volunteer_mode() -> bool:
    return (
        os.getenv("FACE_SERVICE_MODE", "").strip() == "local-volunteer"
        and not any(os.getenv(name) for name in (
            "RENDER", "RENDER_SERVICE_ID", "VERCEL", "VERCEL_ENV", "NETLIFY", "CONTEXT",
            "AWS_EXECUTION_ENV", "AWS_LAMBDA_FUNCTION_NAME", "K_SERVICE", "GAE_ENV", "DYNO",
            "WEBSITE_INSTANCE_ID", "FLY_APP_NAME", "RAILWAY_ENVIRONMENT",
        ))
    )


def private_hosted_mode() -> bool:
    """Only an explicitly configured Render-hosted private service may use this mode."""
    return (
        os.getenv("FACE_SERVICE_MODE", "").strip() == "private-hosted"
        and os.getenv("NODE_ENV", "").strip() == "production"
        and os.getenv("RENDER")
        and bool(os.getenv("RENDER_SERVICE_ID"))
    )


def inference_mode_configured() -> bool:
    return local_volunteer_mode() or private_hosted_mode()


def service_id() -> Optional[str]:
    if private_hosted_mode():
        value = os.getenv("FACE_SERVICE_ID", "").strip()
        return value if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{2,63}", value) else None
    return os.getenv("FACE_SERVICE_ID", "ncc-face-service-local").strip() or "ncc-face-service-local"


def expected_service_client_id() -> Optional[str]:
    if private_hosted_mode():
        value = os.getenv("FACE_SERVICE_EXPECTED_CLIENT_ID", "").strip()
        return value if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{2,63}", value) else None
    return os.getenv("FACE_SERVICE_EXPECTED_CLIENT_ID", "ncc-backend-local").strip() or "ncc-backend-local"


def service_secret() -> Optional[str]:
    return os.getenv("FACE_SERVICE_SECRET")


BACKEND_CERT_IDENTITY_BY_ENV = {
    "staging": "spiffe://ait-ncc/backend/staging",
    "production": "spiffe://ait-ncc/backend/production",
}
MAX_CLIENT_CERT_ROTATION_OVERLAP_SECONDS = 48 * 60 * 60


def private_deployment_environment() -> str:
    value = os.getenv("FACE_SERVICE_DEPLOYMENT_ENV", "").strip().lower()
    if value not in BACKEND_CERT_IDENTITY_BY_ENV:
        raise RuntimeError("PRIVATE_TLS_DEPLOYMENT_ENV_INVALID")
    return value


def expected_backend_certificate_identity() -> str:
    return BACKEND_CERT_IDENTITY_BY_ENV[private_deployment_environment()]


def private_client_certificate_policy(now: Optional[datetime] = None) -> dict[str, object]:
    """Return the environment identity and active leaf fingerprints.

    Rotation may temporarily authorize current + next leaf fingerprints, but
    the overlap deadline is capped at 48 hours. After the deadline, only the
    next fingerprint is accepted. Emergency retirement is immediate by
    removing a fingerprint and restarting the service.
    """
    private_deployment_environment()
    current = os.getenv("FACE_SERVICE_CLIENT_CERT_SHA256", "").strip().lower()
    next_fingerprint = os.getenv("FACE_SERVICE_CLIENT_CERT_NEXT_SHA256", "").strip().lower()
    until_text = os.getenv("FACE_SERVICE_CLIENT_CERT_ROTATION_OVERLAP_UNTIL", "").strip()
    fingerprint_pattern = re.compile(r"^[a-f0-9]{64}$")
    if not fingerprint_pattern.fullmatch(current):
        raise RuntimeError("PRIVATE_TLS_CLIENT_FINGERPRINT_INVALID")
    if next_fingerprint:
        if not fingerprint_pattern.fullmatch(next_fingerprint) or next_fingerprint == current or not until_text:
            raise RuntimeError("PRIVATE_TLS_ROTATION_CONFIG_INVALID")
        try:
            until = datetime.fromisoformat(until_text.replace("Z", "+00:00"))
        except ValueError as error:
            raise RuntimeError("PRIVATE_TLS_ROTATION_CONFIG_INVALID") from error
        if until.tzinfo is None:
            raise RuntimeError("PRIVATE_TLS_ROTATION_CONFIG_INVALID")
        current_time = now or datetime.now(timezone.utc)
        if (until - current_time).total_seconds() > MAX_CLIENT_CERT_ROTATION_OVERLAP_SECONDS:
            raise RuntimeError("PRIVATE_TLS_ROTATION_WINDOW_TOO_LONG")
        if current_time < until:
            accepted = (current, next_fingerprint)
        else:
            accepted = (next_fingerprint,)
    else:
        if until_text:
            raise RuntimeError("PRIVATE_TLS_ROTATION_CONFIG_INVALID")
        accepted = (current,)
    return {
        "identity": expected_backend_certificate_identity(),
        "fingerprints": accepted,
    }


def private_tls_files() -> dict[str, str]:
    """Validate mounted private-hosted TLS material without logging contents."""
    if not private_hosted_mode():
        raise RuntimeError("PRIVATE_TLS_HOSTED_MODE_REQUIRED")
    # Fail startup when the service environment or certificate rotation state
    # is incomplete, before opening a listener.
    private_client_certificate_policy()
    variables = {
        "cert": "FACE_SERVICE_TLS_CERT_FILE",
        "key": "FACE_SERVICE_TLS_KEY_FILE",
        "client_ca": "FACE_SERVICE_CLIENT_CA_FILE",
    }
    paths: dict[str, str] = {}
    for label, variable in variables.items():
        value = os.getenv(variable, "").strip()
        if not value or not os.path.isabs(value) or not os.path.isfile(value) or not os.access(value, os.R_OK):
            raise RuntimeError("PRIVATE_TLS_CONFIG_INVALID")
        paths[label] = value

    key_mode = stat.S_IMODE(os.stat(paths["key"]).st_mode)
    if key_mode & 0o077:
        raise RuntimeError("PRIVATE_TLS_KEY_PERMISSIONS_INVALID")
    try:
        if b"-----BEGIN CERTIFICATE-----" not in Path(paths["cert"]).read_bytes()[:1024 * 1024]:
            raise RuntimeError("PRIVATE_TLS_CONFIG_INVALID")
        if b"PRIVATE KEY-----" not in Path(paths["key"]).read_bytes()[:1024 * 1024]:
            raise RuntimeError("PRIVATE_TLS_CONFIG_INVALID")
        if b"-----BEGIN CERTIFICATE-----" not in Path(paths["client_ca"]).read_bytes()[:1024 * 1024]:
            raise RuntimeError("PRIVATE_TLS_CONFIG_INVALID")
    except OSError as error:
        raise RuntimeError("PRIVATE_TLS_CONFIG_INVALID") from error
    return paths
