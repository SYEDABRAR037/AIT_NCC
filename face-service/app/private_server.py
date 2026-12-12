"""Fail-closed HTTPS/mTLS Uvicorn entrypoint for the Render Private Service."""

import os
import ssl

import uvicorn
from uvicorn.protocols.http.h11_impl import H11Protocol

from .config import private_hosted_mode, private_tls_files
from .client_identity import is_authorized_backend_certificate


class BackendIdentityH11Protocol(H11Protocol):
    """Reject a trusted-but-wrong client leaf before creating an HTTP request."""

    def connection_made(self, transport):
        ssl_object = transport.get_extra_info("ssl_object")
        peer_certificate = ssl_object.getpeercert() if ssl_object is not None else None
        peer_certificate_der = ssl_object.getpeercert(binary_form=True) if ssl_object is not None else None
        if not is_authorized_backend_certificate(peer_certificate, peer_certificate_der):
            # Do not trust X-Forwarded-* or any HTTP header as evidence of the
            # TLS peer. Invalid identities are closed before an ASGI request
            # can be created or logged.
            transport.close()
            return
        super().connection_made(transport)


def run_private_tls(host: str = "0.0.0.0", port: int = 8000) -> None:
    if not private_hosted_mode():
        raise RuntimeError("PRIVATE_HOSTED_RUNTIME_REQUIRED")
    paths = private_tls_files()

    # Set before Uvicorn imports app.main. Directly running `uvicorn
    # app.main:app` in private-hosted mode fails instead of serving HTTP.
    os.environ["FACE_SERVICE_TLS_ACTIVE"] = "true"
    config = uvicorn.Config(
        "app.main:app",
        host=host,
        port=port,
        http=BackendIdentityH11Protocol,
        ssl_certfile=paths["cert"],
        ssl_keyfile=paths["key"],
        ssl_ca_certs=paths["client_ca"],
        ssl_cert_reqs=ssl.CERT_REQUIRED,
        ssl_version=ssl.PROTOCOL_TLS_SERVER,
        access_log=False,
        server_header=False,
        proxy_headers=False,
    )
    # load() validates that cert/key/CA files are usable before the socket opens.
    config.load()
    if config.ssl is None:
        raise RuntimeError("PRIVATE_TLS_CONTEXT_UNAVAILABLE")
    config.ssl.minimum_version = ssl.TLSVersion.TLSv1_2
    config.ssl.verify_mode = ssl.CERT_REQUIRED
    uvicorn.Server(config).run()


def main() -> None:
    run_private_tls()


if __name__ == "__main__":
    main()
