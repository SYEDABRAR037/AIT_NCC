# Local Face Attendance Run Guide (macOS)

This guide runs the face pipeline only on your Mac for local development and
consenting volunteer tests. Production and hosted biometric attendance remain
disabled. Do not use actual NCC cadet images or records.

## 1. Prepare the local Python environment

From the repository root:

```sh
cd "$(git rev-parse --show-toplevel)"
python3 --version
python3 -m venv face-service/.venv
source face-service/.venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -r face-service/requirements.txt
python -m pip install -r face-service/requirements-convert.txt
```

The conversion dependency set includes PyTorch and is separate from the
runtime requirements. Keep the virtual environment local; do not commit it.

Install the JavaScript dependencies from the checked-in lockfiles before
running Prisma or starting the apps. This avoids `npx` fetching an unrelated
global/latest CLI in a fresh worktree:

```sh
cd "$(git rev-parse --show-toplevel)/backend"
npm ci
cd "$(git rev-parse --show-toplevel)/frontend"
npm ci
```

## 2. Download pinned models and convert MiniFASNet

Download YuNet and SFace from the pinned sources and verify their SHA-256
hashes:

```sh
cd "$(git rev-parse --show-toplevel)/face-service"
source .venv/bin/activate
python scripts/download_models.py
```

Fetch the pinned Silent-Face-Anti-Spoofing source revision and convert its
MiniFASNetV2 and MiniFASNetV1SE weights to ONNX:

```sh
git clone https://github.com/minivision-ai/Silent-Face-Anti-Spoofing.git /tmp/ncc-silent-face-source
git -C /tmp/ncc-silent-face-source checkout b6d5f04ad78778917853b25c778acef6d5626d15
python scripts/convert_antispoof_to_onnx.py --source-dir /tmp/ncc-silent-face-source
```

The scripts verify pinned source/checkpoint hashes and write a local artifact
manifest. Verify the manifest before opting in. Model files and manifests are
ignored local artifacts and must not be committed.

Run the real-model smoke tests and the service unit tests:

```sh
python -m unittest discover -s tests -v
```

These tests use synthetic arrays. Passing them does not establish accuracy,
anti-spoof effectiveness, fairness, or production suitability.

## 3. Prepare an isolated local PostgreSQL 17 database

Install and start Docker Desktop first. The repository compose profile exposes
only `127.0.0.1:55432` and has its own uniquely named volume. Generate a unique
run ID and temporary local-only passwords; do not reuse any Supabase or Render
connection settings:

```sh
cd "$(git rev-parse --show-toplevel)"
export NCC_ATTENDANCE_IT_RUN_ID="$(uuidgen | tr '[:upper:]' '[:lower:]')"
export NCC_ATTENDANCE_IT_BOOTSTRAP_ROLE=postgres
export NCC_ATTENDANCE_IT_BOOTSTRAP_PASSWORD="$(openssl rand -hex 32)"
export NCC_ATTENDANCE_IT_BOOTSTRAP_DATABASE=postgres
export POSTGRES_USER=local-compose-placeholder
export POSTGRES_PASSWORD="$(openssl rand -hex 32)"
export POSTGRES_DB=local-compose-placeholder
export JWT_SECRET="$(openssl rand -hex 32)"
cat > /tmp/ncc-face-postgres17.env <<EOF
NCC_ATTENDANCE_IT_RUN_ID=$NCC_ATTENDANCE_IT_RUN_ID
NCC_ATTENDANCE_IT_BOOTSTRAP_ROLE=$NCC_ATTENDANCE_IT_BOOTSTRAP_ROLE
NCC_ATTENDANCE_IT_BOOTSTRAP_PASSWORD=$NCC_ATTENDANCE_IT_BOOTSTRAP_PASSWORD
NCC_ATTENDANCE_IT_BOOTSTRAP_DATABASE=$NCC_ATTENDANCE_IT_BOOTSTRAP_DATABASE
POSTGRES_USER=$POSTGRES_USER
POSTGRES_PASSWORD=$POSTGRES_PASSWORD
POSTGRES_DB=$POSTGRES_DB
JWT_SECRET=$JWT_SECRET
EOF
docker compose --env-file /tmp/ncc-face-postgres17.env --profile attendance-pg17-test up -d postgres17-test
```

Create a unique, non-superuser test role and empty database:

```sh
run_compact="$(printf '%s' "$NCC_ATTENDANCE_IT_RUN_ID" | tr -d '-')"
export NCC_ATTENDANCE_IT_DATABASE_NAME="ncc_attendance_test_$run_compact"
export NCC_ATTENDANCE_IT_DATABASE_ROLE="ncc_it_$run_compact"
export NCC_ATTENDANCE_IT_DATABASE_PASSWORD="$(openssl rand -hex 32)"
container_id="$(docker compose --env-file /tmp/ncc-face-postgres17.env --profile attendance-pg17-test ps -q postgres17-test)"
docker exec "$container_id" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c "CREATE ROLE $NCC_ATTENDANCE_IT_DATABASE_ROLE LOGIN PASSWORD '$NCC_ATTENDANCE_IT_DATABASE_PASSWORD'"
docker exec "$container_id" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE $NCC_ATTENDANCE_IT_DATABASE_NAME OWNER $NCC_ATTENDANCE_IT_DATABASE_ROLE"
export DATABASE_URL="postgresql://$NCC_ATTENDANCE_IT_DATABASE_ROLE:$NCC_ATTENDANCE_IT_DATABASE_PASSWORD@127.0.0.1:55432/$NCC_ATTENDANCE_IT_DATABASE_NAME?schema=public"
export DIRECT_URL="$DATABASE_URL"
```

Verify the target before migration or tests. The connection host below must be
loopback, the database and role must match the generated names, PostgreSQL must
be version 17, and the runtime role must not be a superuser:

```sh
PGPASSWORD="$NCC_ATTENDANCE_IT_DATABASE_PASSWORD" psql -h 127.0.0.1 -p 55432 -U "$NCC_ATTENDANCE_IT_DATABASE_ROLE" -d "$NCC_ATTENDANCE_IT_DATABASE_NAME" -c "SELECT current_database(), current_user, version(), (SELECT rolsuper FROM pg_roles WHERE rolname=current_user)"
```

Proceed only if the result shows the exact generated database and role,
PostgreSQL 17, and `rolsuper = false`. The server-side address may be Docker's
bridge address; the client command and Prisma URL must still use `127.0.0.1`.
Then apply the repository migration chain to this new local database:

```sh
cd backend
PRISMA_DONT_LOAD_DOTENV=1 npx prisma migrate deploy
npx prisma validate
```

Start Mailpit in a loopback-only Docker profile for local OTP capture. The SMTP
port is `127.0.0.1:1025`; open the inbox at **http://127.0.0.1:8025**. This
profile is separate from the application database and is not a production mail
provider:

```sh
cd "$(git rev-parse --show-toplevel)"
docker compose --env-file /tmp/ncc-face-postgres17.env \
  --profile attendance-pg17-test --profile local-mail-sink \
  up -d postgres17-test mailpit
```

The integration test has an additional identity guard and requires explicit
confirmation:

```sh
export ALLOW_DISPOSABLE_TEST_DB=true
export DISPOSABLE_TEST_DATABASE_URL="$DATABASE_URL"
export NCC_DISPOSABLE_DB_CONFIRMATION=I_CONFIRMED_THIS_IS_AN_EMPTY_DISPOSABLE_TEST_DATABASE
export PRISMA_DONT_LOAD_DOTENV=1
NODE_ENV=test PURE_MOCK_TEST=true npx ts-node src/__tests__/attendance-postgres.integration.test.ts
```

## 4. Configure ignored local opt-in settings

From the repository root, copy the tracked example to the ignored local file:

```sh
cd "$(git rev-parse --show-toplevel)"
cp .env.local.example .env.local
```

Add the local-only mail sink opt-in. The backend refuses to start with this
flag unless `NODE_ENV=development`, `DATABASE_URL` is a loopback PostgreSQL
URL, the mail sink is exactly `127.0.0.1:1025`, no hosted-runtime markers or
external mail-provider settings are present, and OTP recipients end in
`@ncc.local.test`. Do not put these settings in a hosted environment.

```sh
cat >> .env.local <<'EOF'
NCC_LOCAL_MAIL_SINK_ENABLED=true
NCC_LOCAL_MAIL_SINK_SMTP_HOST=127.0.0.1
NCC_LOCAL_MAIL_SINK_SMTP_PORT=1025
EOF
chmod 600 .env.local
```

Create six synthetic accounts in the verified disposable database. Continue in
the same shell where the disposable PostgreSQL variables from step 3 are set;
the script independently checks UUID-derived database/role names, loopback
port, database owner, non-superuser role, and PostgreSQL 17 before writing.
It refuses to overwrite existing synthetic accounts or credentials:

```sh
cd "$(git rev-parse --show-toplevel)"
set -a; source .env.local; set +a
export NCC_ALLOW_UTILITY_DATABASE=true
export NCC_UTILITY_DATABASE_URL="$DATABASE_URL"
export NCC_LOCAL_SEED_CONFIRMATION=I_CONFIRMED_THIS_IS_A_LOCAL_DISPOSABLE_TEST_DATABASE
export NCC_ATTENDANCE_IT_RUN_ID="$(
python3 - <<'PY'
import os, re
from urllib.parse import urlparse
database = urlparse(os.environ['DATABASE_URL']).path.lstrip('/').split('?', 1)[0]
match = re.fullmatch(r'ncc_attendance_test_([0-9a-f]{32})', database)
if not match:
    raise SystemExit('DATABASE_URL is not the generated disposable test database')
print(match.group(1))
PY
)"
export NCC_ATTENDANCE_IT_DATABASE_NAME="ncc_attendance_test_$(printf '%s' "$NCC_ATTENDANCE_IT_RUN_ID" | tr -d '-')"
export NCC_ATTENDANCE_IT_DATABASE_ROLE="ncc_it_$(printf '%s' "$NCC_ATTENDANCE_IT_RUN_ID" | tr -d '-')"
cd backend
NODE_ENV=development PRISMA_DONT_LOAD_DOTENV=1 npm run seed:local-test-data
```

Generated passwords are written only to ignored
`backend/.local-test-accounts.json` with mode `0600`. The synthetic identities
are:

| Email | Regimental number | Role |
|---|---|---|
| `ano@ncc.local.test` | `LOCAL-ANO-0001` | `ADMIN_ANO` |
| `platoon.senior@ncc.local.test` | `LOCAL-PS-0001` | `PLATOON_SENIOR` |
| `senior@ncc.local.test` | `LOCAL-SEN-0001` | `SENIOR` |
| `cadet1@ncc.local.test` | `LOCAL-CDT-0001` | `CADET` (SW) |
| `cadet2@ncc.local.test` | `LOCAL-CDT-0002` | `CADET` (SD) |
| `cadet3@ncc.local.test` | `LOCAL-CDT-0003` | `CADET` (SW) |

Cadet password login accepts the regimental number; the existing local
password remains in the ignored `backend/.local-test-accounts.json` file.

All cadets have active accounts and explicit synthetic ANO final-approval
review records (the schema has one account-status field, and ACTIVE is required
for full cadet portal login). They share the synthetic `Local Test Platoon`.
The Platoon Senior is assigned to that platoon, and the Senior is assigned to
all three synthetic cadets. No real student/cadet data is used.

Generate local-only secrets:

```sh
openssl rand -hex 32
python3 -c 'import base64,secrets; print(base64.b64encode(secrets.token_bytes(32)).decode())'
```

Edit `.env.local` with a text editor and set the generated local values for
`FACE_SERVICE_SECRET` and the base64 key in `BIOMETRIC_ENCRYPTION_KEYS`. Add the
local `DATABASE_URL` and `DIRECT_URL` from step 3. After confirming the model
manifest hashes, set these local-only flags in `.env.local`:

Write the keyring value as valid shell-quoted JSON, for example:
`BIOMETRIC_ENCRYPTION_KEYS='{"local-dev-key":"<generated-base64-key>"}'`.
Keep the quotes around the JSON value so sourcing `.env.local` preserves valid
JSON.

In the ignored root `.env.local`, set `BIOMETRICS_ENABLED`,
`BIOMETRIC_LOCAL_VOLUNTEER_MODE`, `FACE_MODEL_ARTIFACTS_CLEARED`, and
`LOCAL_FACE_DIAGNOSTICS` to `true`. In ignored `frontend/.env.local`, set
`VITE_LOCAL_BIOMETRIC_VOLUNTEER_MODE` and `VITE_LOCAL_SCAN_DIAGNOSTICS` to
`true`. Tracked configuration and production builds keep these flags off.

These settings are for local development only. The tracked example keeps all
enable flags false. Never copy these flags to a hosted environment. The
backend rejects hosted-runtime markers and non-loopback face-service URLs.

## 5. Start the services

Open three Terminal windows. Source the ignored local settings in each one.

**Terminal 1 — face service**

```sh
cd "$(git rev-parse --show-toplevel)"
set -a; source .env.local; set +a
cd face-service
source .venv/bin/activate
uvicorn app.main:app --host 127.0.0.1 --port 8765
```

**Terminal 2 — backend**

```sh
cd "$(git rev-parse --show-toplevel)"
set -a; source .env.local; set +a
cd backend
NODE_ENV=development PRISMA_DONT_LOAD_DOTENV=1 npm run dev
```

**Terminal 3 — frontend**

```sh
cd "$(git rev-parse --show-toplevel)"
set -a; source .env.local; set +a
cd frontend
npm run dev -- --host 127.0.0.1
```

Open the local Vite URL printed in Terminal 3. Confirm the face service reports
available only in this local opt-in configuration. If it is unavailable, use
manual attendance; do not bypass the guard.

To use the test login OTP, keep Mailpit running and open
**http://127.0.0.1:8025**. Log in with one of the synthetic emails above and
the generated password from the ignored local credentials file. The OTP is
visible only in the local Mailpit inbox. No live email is sent.

### Restarting local biometric volunteer mode

The opt-in flags belong only in the ignored root `.env.local` and
`frontend/.env.local` files. After changing them, stop and restart the face
service, backend, and Vite dev server; the backend and Vite read their flags at
process/build startup. Keep the configured database URL pointed at the verified
disposable loopback PostgreSQL 17 database.

```sh
# From the repository root, after confirming .env.local points to the disposable 127.0.0.1 database:
set -a; source .env.local; set +a
cd face-service && source .venv/bin/activate
uvicorn app.main:app --host 127.0.0.1 --port 8765

# In another terminal, root directory:
set -a; source .env.local; set +a
export NODE_ENV=development PRISMA_DONT_LOAD_DOTENV=1
cd backend && npm run dev

# In another terminal, root directory:
set -a; source .env.local; set +a
cd frontend && npm run dev -- --host 127.0.0.1
```

The face-service health endpoint must report `ready-local-only` and
`model_ready: true` at `http://127.0.0.1:8765/health`. Backend biometric policy
and consent-status responses report a separate `localReadiness` reason. A
ready model does not mean the session gallery is populated: enrollment requires
the cadet's own active consent, and only enrolled cadets in the operator's
current roster are loaded into that session gallery.

In the Senior Cadet Panel, use **My Cadets → Local face enrollment / consent
status** on a cadet row. This entry is present only in local development when
the Vite local-volunteer flag is enabled. The dialog explains whether the
cadet's consent is active and whether the backend can reach ready local models.
Do not enroll an actual cadet; use only a consenting volunteer who is not an
NCC cadet.

The scanner lock is a five-minute lease renewed by the active scanner every
minute. Use **End Attendance** to close the session and release its lease, or
**Release my scanner lease** to release scanner control while leaving the
session open. ANO/Admin can release another operator's lease from the conflict
banner. Only the current owner or ANO/Admin is authorized to release it.

Guided enrollment uses `ENROLL_SAMPLE_COUNT` in the ignored root
`.env.local`. It defaults to `3` and accepts only `3`, `4`, or `5`. Every
sample is frontal: face the camera, stay centered, and keep still. The first
sample is captured as soon as quality and passive liveness pass; later samples
are spaced about one second apart. The consent-status response provides the
configured count, and the backend independently enforces that many FRONT
samples. Restart the backend after changing the count. Duplicate-face checks,
subject consent, quality, and passive-liveness checks still apply to every
enrollment.

Buttons prefixed **Simulation only** exercise display states only. They do not
run face recognition, mark attendance, or show a simulated identity as a real
successful match.

## 6. Test in this order

Use synthetic local accounts for attendance integrity. For biometric testing,
use only a consenting volunteer who is not an NCC cadet, on a device they
control. The volunteer must sign in to their own cadet account and grant their
own explicit consent; a staff member cannot grant consent for them.

1. **Manual attendance first.** Sign in as
   `platoon.senior@ncc.local.test` (`PLATOON_SENIOR`). Open the Attendance
   panel, create a session for `Local Test Platoon`, mark
   `Synthetic Cadet One` (`cadet1@ncc.local.test`) present manually, and verify
   the counter/report. End the session and open its final report. Try marking
   the same cadet again only if the UI offers a safe duplicate check. Do this
   before using the camera so manual fallback is independently checked.
2. **Enrollment second.** As the consenting volunteer, sign in to their own
   cadet account, open Profile, and use the voluntary biometric consent card
   to review and grant consent. Once local readiness is `READY`, choose
   **Enroll my face** in that same profile section; camera access and capture
   stay unavailable before active consent. The cadet's authenticated account
   is the only enrollment subject, regardless of any client-supplied ID. The
   Senior Cadet Panel's **My Cadets → Local face enrollment / consent status**
   remains an assisted fallback, but staff cannot grant consent. Either route
   uses the same configured 3–5 frontal auto-captured samples, quality and
   passive-liveness checks, encrypted template storage, and server-side
   duplicate-face check. After success, the profile shows **Face attendance:
   Enrolled** and the enrollment date; the next attendance session loads the
   enrolled, consented template automatically. Revoke consent from the cadet
   profile afterward and confirm the template is removed.
3. **Scanner third.** Open an active local test session as an authorized
   operator and acquire the scanner lease. The volunteer may then scan. Confirm
   the backend prompts **Blink once** after detecting a centered, live face.
   Blink within about two seconds; only then does it require 2 matching
   recognition decisions out of 3. The server verifies the same face throughout
   the challenge and records the result via the canonical attendance writer,
   displaying “REGIMENTAL NUMBER — NAME — Marked Present”.
   Test a duplicate scan, stop the session, and confirm all camera tracks stop.

### Resetting synthetic local biometric enrollment

Use this only when a synthetic `@ncc.local.test` cadet's local test enrollment
needs to be reset. From the repository root, load the ignored disposable
PostgreSQL 17 settings used in step 4, then run:

```sh
export ALLOW_DISPOSABLE_TEST_DB=true
export NCC_DISPOSABLE_DB_CONFIRMATION=I_CONFIRMED_THIS_IS_AN_EMPTY_DISPOSABLE_TEST_DATABASE
export DISPOSABLE_TEST_DATABASE_URL="$DATABASE_URL"
cd backend
PRISMA_DONT_LOAD_DOTENV=1 npm run cleanup:local-synthetic-biometric-templates
```

The script verifies the UUID-bound database name, matching role and URL,
loopback host, port 55432, database owner, non-superuser role, and PostgreSQL
17 version before writing. It only selects CADET accounts whose email ends
with `@ncc.local.test`. It deletes those cadets' protected template rows,
resets enrollment status to `NOT_ENROLLED`, preserves consent, and writes an
audit log entry for each cadet that needed a reset. It prints aggregate counts
only; it never prints template contents or encryption material. Do not point
it at a hosted or non-disposable database.

Do not use the local evaluation tool with cadet data. A volunteer manifest, if
used, must remain outside the repository and contain only consented test data:

```sh
cd "$(git rev-parse --show-toplevel)/face-service"
source .venv/bin/activate
python scripts/evaluate.py /absolute/path/to/consented-volunteer-manifest.csv
```

## 7. Stop local services

Stop each foreground service with `Control-C`. Stop the PostgreSQL test service
without deleting its volume:

```sh
cd "$(git rev-parse --show-toplevel)"
docker compose --env-file /tmp/ncc-face-postgres17.env --profile attendance-pg17-test stop postgres17-test
```

Do not use `docker compose down -v`; the named local test volume contains the
disposable test run and is deliberately preserved for inspection.

## Known limits

This procedure proves local setup and workflow execution only. It is not
production approval. Recognition accuracy, false-accept/reject rates,
presentation-attack performance, demographic fairness, independent security
review, training-data provenance, privacy/legal approval, and institutional
approval remain open gates. Automated tests use synthetic data and never send
real messages.

## Local scan diagnostics and metrics

Diagnostics remain hidden unless the local frontend build opts in with
`VITE_LOCAL_SCAN_DIAGNOSTICS=true`, the browser page is served from localhost,
and `VITE_API_BASE_URL` resolves to an HTTP loopback backend. Set
`LOCAL_FACE_DIAGNOSTICS=true` in the ignored backend env to append non-identifying
JSONL frame metrics to `backend/.local/scan-metrics.jsonl`. Metrics contain
verdicts, scores, face dimensions, blur, round-trip duration, and vote state;
they never contain images, embeddings, cadet names, or IDs. The `.local` folder
is gitignored. Do not enable diagnostics on hosted environments.

The scanner captures majority-vote frames 80 ms apart and polls for the next
scan every 200 ms. It prompts the active liveness challenge after the server
detects a centered face. The local default is `ACTIVE_LIVENESS=off`; mandatory
passive PAD still runs. Set `ACTIVE_LIVENESS=blink` to add a blink challenge,
or `random` to pick blink or a slight left/right turn. The confirmation remains
visible for two seconds. Frame cadence is tuned to keep the three-frame capture
window short; total recognition time depends on the local hardware and service
latency, so use the scanner diagnostics for real-device measurement. Set the
active mode in ignored backend and face-service local env files and restart both
services.
The face-service must have the checksum-verified `face_landmarker.task` and
MediaPipe runtime or it fails closed. Face Landmarker is used only server-side;
browser-reported blink results are never trusted.

An active blink prompt is an additional check, not proof against video replay:
a blink challenge alone does not stop a replayed video that contains a blink.
Test replay and printed/screen photos under supervision and treat any accepted
spoof as a stop-work blocker. Passive PAD remains mandatory on the challenge
and recognition frames.

Local diagnostics include the backend-measured time from the first successful
challenge face detection through the persisted PRESENT write. After a
consenting volunteer has tried the scanner, the summary command reports p50/p95
for frame round-trip and face-seen-to-present samples. No webcam result is
assumed from these configured timings.

`SCAN_CONFIRM_FRAMES` must be the same odd value (3 to 9) in the backend and
frontend env. The backend requires a strict majority on the same identity.
Thresholds `LIVENESS_MIN`, `MATCH_MIN`, `MARGIN_MIN`, and `MIN_FACE_PX` are
explained, with a supervised spoof checklist, in
[`face-service/docs/LOCAL_SPOOF_CHECK.md`](../face-service/docs/LOCAL_SPOOF_CHECK.md).
Enrollment records now retain only numeric per-sample quality scores (not
frames or embeddings) in `BiometricEnrollment.sampleQualityScores`. The
additive migration `20261206120000_enrollment_sample_quality` must be applied
to the disposable local database before using this branch. The enrollment-only
`ENROLL_SAMPLE_QUALITY_MIN` defaults to `0.50` on the 0–1 heuristic quality
score; it is a conservative review gate, not an empirically calibrated accuracy
threshold. Existing enrollment remains accepted only when the frame passes the
hard brightness/backlight, blur, face-size and PAD gates. Keep `LIVENESS_MIN`,
`MATCH_MIN`, and `MARGIN_MIN` unchanged until controlled volunteer measurements
support any adjustment. Cadet One's legacy aggregate quality was `0.5833`; no
per-sample values were retained for that enrollment, so re-enrollment in even
front lighting is needed to obtain three comparable individual measurements.
After a volunteer test, summarize metrics with:

```bash
python3 scripts/summarize-scan-metrics.py backend/.local/scan-metrics.jsonl
```

A printed photo, screen photo, or replay producing any `MATCH` is a stop-work
blocker. Existing synthetic model smoke tests are not a substitute for those
volunteer trials; no real-device accuracy conclusion is claimed.


### Active blink model and licensing notes

The blink detector uses pinned MediaPipe Face Landmarker task assets. The
upstream MediaPipe Face Mesh V2 model card states Apache-2.0; this is evidence
for the documented model, not a complete legal determination for every bundled
asset. The task bundle is checksum-pinned by `face-service/scripts/download_models.py`
and downloaded locally rather than committed. Model training-data provenance,
the exact task-bundle packaging/licensing scope, and NCC institutional approval
remain unresolved and gate any production use. Reference: [Face Landmarker
documentation](https://developers.google.com/edge/mediapipe/solutions/vision/face_landmarker?tab=Python),
[Face Mesh V2 model card](https://storage.googleapis.com/mediapipe-assets/Model%20Card%20MediaPipe%20Face%20Mesh%20V2.pdf).
