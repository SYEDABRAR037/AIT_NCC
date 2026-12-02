import os
from typing import Optional


def biometrics_enabled() -> bool:
    return os.getenv("BIOMETRICS_ENABLED", "false").strip().lower() == "true"


def model_artifacts_cleared() -> bool:
    # This is a separate, manually reviewed deployment gate. A downloaded model
    # or caller-supplied flag cannot create clearance by itself.
    return os.getenv("FACE_MODEL_ARTIFACTS_CLEARED", "false").strip().lower() == "true"


def service_secret() -> Optional[str]:
    return os.getenv("FACE_SERVICE_SECRET")
