# NCC internal face-service scaffold

This service is private-network infrastructure, not a public API. It has no
recognition or PAD model integrated. All processing routes fail closed by
default. Do not set `BIOMETRICS_ENABLED=true`; the application has not cleared
the exact recognition and PAD artifacts or institutional processing gates.

## Local development

Use Python 3.11 and a virtual environment. Install `requirements.txt`, then run
`uvicorn app.main:app --host 127.0.0.1 --port 8000`. The service secret is not
provided in this repository; use a disposable local-only value for contract
tests. Never commit it. The health route exposes only service readiness flags.

The gallery store is process memory only, has bounded TTLs, rejects duplicate
subject IDs/non-finite vectors, and is removed on explicit deletion or expiry.
The HTTP API never returns embeddings. No image bytes are written to disk or
logged. Service restarts discard all galleries.

## Current behavior

The API contract, internal-secret check, image size/content-type checks, and
ephemeral gallery primitives are implemented. Enrollment analysis and frame
verification intentionally return a fail-closed unavailable result because
model artifacts, weight rights, training provenance, PAD performance, and
institutional clearance remain unresolved. A running camera or passing mock
test is not recognition.

Run the synthetic safety contract tests with `python -m unittest discover -s
tests`. These do not test face recognition.
