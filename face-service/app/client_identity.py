"""Validate mTLS peer identity from the TLS socket, never HTTP headers."""

import hashlib
import hmac
from datetime import datetime
from typing import Any, Optional

from .config import private_client_certificate_policy


def is_authorized_backend_certificate(
    certificate: dict[str, Any],
    certificate_der: bytes,
    now: Optional[datetime] = None,
) -> bool:
    if not certificate or not certificate_der:
        return False
    try:
        policy = private_client_certificate_policy(now)
        expected_identity = policy["identity"]
        allowed_fingerprints = policy["fingerprints"]
        sans = certificate.get("subjectAltName", ())
        identities = {
            value for kind, value in sans
            if kind == "URI" and isinstance(value, str)
        }
        fingerprint = hashlib.sha256(certificate_der).hexdigest()
        return (
            expected_identity in identities
            and any(hmac.compare_digest(fingerprint, allowed) for allowed in allowed_fingerprints)
        )
    except (KeyError, TypeError, ValueError, RuntimeError):
        return False
