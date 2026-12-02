import os
from typing import Optional


def biometrics_enabled() -> bool:
    return os.getenv("BIOMETRICS_ENABLED", "false").strip().lower() == "true"


def model_artifacts_cleared() -> bool:
    # This is a separate, manually reviewed deployment gate. A downloaded model
    # or caller-supplied flag cannot create clearance by itself.
    return os.getenv("FACE_MODEL_ARTIFACTS_CLEARED", "false").strip().lower() == "true"


def local_volunteer_mode() -> bool:
    return (
        os.getenv("FACE_SERVICE_MODE", "").strip() == "local-volunteer"
        and not any(os.getenv(name) for name in (
            "RENDER", "RENDER_SERVICE_ID", "VERCEL", "VERCEL_ENV", "NETLIFY", "CONTEXT",
            "AWS_EXECUTION_ENV", "AWS_LAMBDA_FUNCTION_NAME", "K_SERVICE", "GAE_ENV", "DYNO",
            "WEBSITE_INSTANCE_ID", "FLY_APP_NAME", "RAILWAY_ENVIRONMENT",
        ))
    )


def service_secret() -> Optional[str]:
    return os.getenv("FACE_SERVICE_SECRET")
