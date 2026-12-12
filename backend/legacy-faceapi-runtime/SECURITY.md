# Legacy FaceAPI Runtime Security Boundary

This package is separated from the primary SFace backend. It is disabled by default, is not mounted by the Express application, and has no inference HTTP endpoint. Its health server binds only to `127.0.0.1` and reports `model_loaded: false` and `inference_available: false`; unknown paths return 404.

The package manifest deliberately retains the historical FaceAPI/TensorFlow dependency chain, so its own `npm audit` is expected to report advisories. Do not suppress them, install this package as part of the primary backend, or deploy it as a hosted service. The isolated Dockerfile exists for packaging/build review only. Model binaries are not included. `model-assets.json` records pinned checksums and keeps source provenance/rights pending.

The runtime gate requires explicit local development mode, `LEGACY_FACEAPI_RUNTIME_ENABLED=true`, `BIOMETRICS_ENABLED=true`, `FACE_API_MODEL_ARTIFACTS_CLEARED=true`, and loopback binding. These settings do not grant institutional approval or model clearance. This phase does not execute model loading or inference.

Historical database records remain encrypted and tagged with provider, model version, and descriptor format. The primary SFace roster filters by its own exact provider/model/format metadata; FaceAPI vectors must never be treated as SFace. No record is deleted, migrated, reinterpreted, or converted by this isolation change. Retention/deletion for legacy records remains an owner/privacy decision.
