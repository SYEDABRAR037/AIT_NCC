# AIT NCC internal face service

This local service provides the server-side YuNet + SFace + dual MiniFASNet
pipeline for the automatic 1:N attendance contract. One atomic
`POST /identify-roster` operation receives a bounded request-scoped gallery
from backend-decrypted SFace templates and exactly three JPEG frames. The
service processes each frame against that request's gallery, runs both PAD
models, and returns structured per-frame decisions. No gallery is stored
between requests; the browser never receives a gallery or trusted identity.
SFace and PAD artifact/training-data rights and recognition/PAD performance
have not been cleared for real processing. The separate FaceAPI descriptors
are incompatible and are not read by this route.

On 11 December 2026 the two pinned MiniFASNet checkpoints were downloaded to
the ignored local `models/` directory, hash-verified, converted with the pinned
converter, and smoke-tested on synthetic tensors only. This verifies file
integrity and runtime shape, not license, accuracy, or attack resistance. The
files remain local and are not committed. Do not enable biometric flags, collect
volunteer samples, or run real inference until the blockers in
`docs/biometric-model-clearance.md` and `docs/biometric-implementation-status.md`
are resolved. Hosted biometric processing remains disabled.

## Local model setup

Mocked contract tests require no weights. Do not fetch or execute any additional
weights while the model-rights gate is open. The ignored MiniFASNet files in
this local checkout were fetched only for source-checksum, conversion, and
synthetic-runtime verification; they are not cleared for PAD decisions on real
faces.

```sh
python3 -m venv .venv
. .venv/bin/activate
pip install -r requirements.txt
python -m unittest discover -s tests -v
```

Do not run scripts/evaluate.py until exact model and dataset rights are cleared
and an approved evaluation protocol exists. Never use NCC cadet data for the
first real pilot.

Downloaded model binaries and `download-manifest.json` are ignored local files.
The scripts pin immutable source revisions and verify source weight hashes;
conversion also records the local ONNX hashes. Never commit weight files.

Copy the root example to an ignored local file, then edit that local copy.
Do not put a real database URL in a tracked file:

```sh
cp .env.local.example .env.local
```

Keep every biometric flag false. A checksum verifies file integrity, not legal
or operational clearance. Do not set `FACE_MODEL_ARTIFACTS_CLEARED`,
`PAD_MODEL_ARTIFACTS_CLEARED`, backend `BIOMETRICS_ENABLED`, or
`BIOMETRIC_LOCAL_VOLUNTEER_MODE` just because model files exist. The local startup procedure is blocked until
model rights, privacy, policy publication, and evaluation gates pass.

```sh
python3 -c 'import base64,secrets; print(base64.b64encode(secrets.token_bytes(32)).decode())'
```

The following key-generation commands are not for use until those gates pass:

```sh
# Blocked until clearance. Terminal 1 — face service
cd face-service
set -a; source ../.env.local; set +a
source .venv/bin/activate
uvicorn app.main:app --host 127.0.0.1 --port 8765

# Terminal 2 — backend (after exporting verified local DATABASE_URL and DIRECT_URL)
cd backend
set -a; source ../.env.local; set +a
NODE_ENV=development PRISMA_DONT_LOAD_DOTENV=1 npm run dev

# Terminal 3 — frontend
cd frontend
set -a; source ../.env.local; set +a
npm run dev -- --host 127.0.0.1
```

The face-service URL must be `http://127.0.0.1:8765`. The backend additionally
refuses any hosted-runtime marker and requires both `DATABASE_URL` and
`DIRECT_URL` to point to the same loopback PostgreSQL database. Use a newly
created, disposable database reserved for this volunteer exercise; do not point
either URL at staging, production, a shared developer database, or a database
containing NCC cadet records. No tracked config enables any processing switch.
Use a separately consenting adult volunteer, not an actual NCC cadet, and
verify that consent was created by that same volunteer account before
enrollment. Delete the disposable database and local model/gallery data when
the exercise ends.

Run the face service on loopback:

```sh
uvicorn app.main:app --host 127.0.0.1 --port 8765
```

For a containerized local run, use the dedicated Compose file from the repository
root. The container keeps its internal `0.0.0.0:8000` listener so container
networking remains functional, while Docker publishes the service only on the
host loopback address:

```sh
docker compose -f face-service/compose.local.yaml up --build
```

Do not publish port 8000 using an unqualified `-p 8765:8000`; that can expose
the internal listener on external host interfaces. The local Compose service
passes only face-service settings and does not mount NCC database credentials.

The staff and authenticated cadet enrollment APIs are POST
`/api/attendance/biometrics/volunteer/enroll` and POST `/api/biometric/enroll`.
It requires five JPEG samples, authorized staff scope, and current
subject-authored 1:N consent. The backend sends the five frames to this local
service for YuNet/SFace extraction and dual-MiniFASNet PAD, averages the five
normalized `sface-float32-128-v1` descriptors, AES-256-GCM encrypts the
provider/version-bound template, and persists it transactionally. Active
enrollment cannot be overwritten. Consent and provider gates currently keep
this route unavailable.

The original hands-free scanner uses POST
`/api/attendance/sessions/:sessionId/identify-and-mark`. It submits only the
scanner lease and exactly three fresh JPEG frames. The backend derives the
eligible roster, decrypts only current consented SFace templates in server
memory, and sends the bounded ephemeral gallery plus all frames in one
authenticated request to `/identify-roster`. YuNet/SFace processes the three
frames independently and the service returns only per-frame roster match
verdict, confidence, margin, quality and PAD evidence. It has no session or
gallery CRUD API and retains no cross-request identity state. The backend
applies two-of-three same-cadet consensus, with an unconditional whole-scan
veto if any frame is `SPOOF_SUSPECTED`. It checks exact provider, enrollment,
consent policy and encrypted-template fingerprint inside the existing
canonical attendance transaction. Only the committed cadet is returned after
write success. Manual attendance is independent. The request is limited to
1,000 unique gallery entries, exactly three frames of up to 2 MiB each, and
16 MiB serialized JSON. Request-local decoded frames, probe vectors,
descriptors, gallery copies and serialized request buffers are zeroed/cleared
on success or failure on a best-effort basis; Python and NumPy cannot guarantee
physical overwriting of allocator or immutable intermediates.

The face service currently uses cosine `MATCH_MIN=0.45` and ambiguity
`MARGIN_MIN=0.08`; these are code defaults, not validated acceptance criteria.
The prior FaceAPI Euclidean threshold is not used by the SFace route. FaceAPI
embeddings are never compared with SFace embeddings.

The authenticated 1:1 endpoint remains a separate path at POST
/api/attendance/sessions/:sessionId/verify-1-to-1. It takes one selected cadet,
an active lease and exactly three JPEG frames. The backend loads only that
cadet's current encrypted template, checks subject consent and server-side
scope, verifies only against that template, then calls the canonical attendance
writer. It never builds or searches a roster gallery. The attendance
transaction rechecks the exact enrollment, consent grant, encrypted-template
fingerprint, operator scope, session and lease. Any SPOOF_SUSPECTED frame vetoes
the complete scan; otherwise two PAD-passed MATCH frames are required. This
rule is not evidence that the PAD model is reliable. Manual attendance is
independent.

## Verification limits

The MiniFASNet synthetic smoke test was run on 11 December 2026 and confirmed
both ONNX sessions load and emit finite three-class logits on all-zero synthetic
inputs. `test_real_model_smoke.py` for the YuNet/SFace stack was not run because
those artifacts are absent and uncleared. The active YuNet/SFace detector and
recognizer were not loaded or run because those weights remain absent and
uncleared. When authorized, the smoke test verifies the detector,
recognizer and both CPU ONNX PAD sessions load and produce structurally valid
outputs from synthetic arrays. **It does not establish recognition accuracy,
liveness performance, a 3-second target, demographic fairness, or resistance to
real spoof attacks.** The MiniVision reference class index is 1 for live, and
the source's BGR 0–255 CHW preprocessing is preserved. See
docs/biometric-model-clearance.md records the unresolved artifact and
training-data provenance risks.
# Explicit private-hosted runtime (not deployed)

`render.private.template.yaml` and `Dockerfile.private` define a separate
Render Private Service target. The YAML is deliberately a template: its service
name, paid plan sizing, service identity and API-side private DNS allow-list
require manual verification in the Render Dashboard before it is usable. The local
Compose file remains loopback-published and unchanged.

The backend selects the hosted transport only with
`BIOMETRIC_INFERENCE_MODE=PRIVATE_HOSTED`, a production Render runtime,
`https://` transport, the exact hostname copied from Render's Dashboard
Connect > Internal address in `FACE_SERVICE_PRIVATE_HOSTS`, and an explicit
matching `FACE_SERVICE_PRIVATE_PORT`. Render internal addresses use a host and
listening port; they do not have a fixed `.internal` suffix. The configured
destination must use a TLS server certificate valid for that exact internal
hostname. The backend now uses a dedicated HTTPS client with an explicit server
CA, backend client certificate/key, TLS 1.2 minimum, and normal chain/SAN
verification. The `app.private_server` Uvicorn entrypoint requires client
certificates from the configured backend-client CA. The API and inference
service also require a shared 32-character service secret and matching
configured client and service IDs. Private networking by itself is not
authentication. No database URL or database credential belongs in the
inference service. See `docs/biometric-private-mtls-operations.md` for secret
names, certificate operations, and the remaining Render prerequisites.

`GET /internal/health` is authenticated and returns only availability, the
atomic contract version and configured service identity. It does not load
recognition or PAD models. `GET /internal/ready` is a separate authenticated
readiness operation; it is inaccessible until biometric, model and PAD gates
permit model initialization. The ordinary private `/health` endpoint returns
only `disabled` for platform liveness and does not disclose hosted model state.

No Render service has been created or contacted. The private network hostname,
TLS certificate, workspace, environment, region, plan, and API-to-service route
must be verified manually before claiming private connectivity.
