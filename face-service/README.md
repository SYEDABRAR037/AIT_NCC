# AIT NCC internal face service

This service implements real YuNet face detection, SFace embeddings, and the
MiniFASNetV2/V1SE passive PAD checkpoints for **local development and
consenting volunteer tests only**. It is not production-cleared. Production
biometrics remain disabled, and deployment runtimes refuse the local mode.

## Local model setup

Use Python 3.9+ and a disposable environment:

```sh
python3 -m venv .venv
. .venv/bin/activate
pip install -r requirements.txt
pip install -r requirements-convert.txt
python scripts/download_models.py
git clone https://github.com/minivision-ai/Silent-Face-Anti-Spoofing.git /tmp/ncc-silent-face-source
git -C /tmp/ncc-silent-face-source checkout b6d5f04ad78778917853b25c778acef6d5626d15
python scripts/convert_antispoof_to_onnx.py --source-dir /tmp/ncc-silent-face-source
python -m unittest discover -s tests -v
```

For a consenting volunteer evaluation, prepare an external CSV with columns
`path,label,split,subject_id`. Use `split=gallery` for known volunteer reference
images, `split=probe` for evaluation frames, `label=live|spoof`, and
`subject_id=unknown` for live unknown-identity probes. Keep images and this CSV
outside the repository; do not use cadet data. From `face-service/`, run
`python scripts/evaluate.py /absolute/path/to/consented-volunteer-manifest.csv`.
The CLI prints aggregate APCER, BPCER, false reject, and false accept rates only;
it does not print sample paths or identities. These results are exploratory and
do not constitute independent security or institutional approval.

Downloaded model binaries and `download-manifest.json` are ignored local files.
The scripts pin immutable source revisions and verify source weight hashes;
conversion also records the local ONNX hashes. Never commit weight files.

Copy the root example to an ignored local file, then edit that local copy.
Do not put a real database URL in a tracked file:

```sh
cp .env.local.example .env.local
```

Keep the flags false until model checksums are verified. For a local volunteer
run only, set `BIOMETRICS_ENABLED=true`,
`BIOMETRIC_LOCAL_VOLUNTEER_MODE=true`,
`VITE_LOCAL_BIOMETRIC_VOLUNTEER_MODE=true`,
`FACE_SERVICE_MODE=local-volunteer`, and
`FACE_MODEL_ARTIFACTS_CLEARED=true` in that ignored file. Replace the example
service secret and key. Generate a 32-byte AES key value with:

```sh
python3 -c 'import base64,secrets; print(base64.b64encode(secrets.token_bytes(32)).decode())'
```

Put its output as the value in
`BIOMETRIC_ENCRYPTION_KEYS={"local-dev-key":"<base64-output>"}`. Generate a
separate random service secret with `openssl rand -hex 32`. Use only a newly
created local PostgreSQL database after checking its identity; never reuse
Supabase/Render settings. Set `DATABASE_URL` and `DIRECT_URL` only in the local
shell. Each component does not automatically load a root `.env.local`, so
source it explicitly before launching each process:

```sh
# Terminal 1 — face service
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

The Node server keeps all raw frames in memory only, processes five samples for
enrollment, AES-256-GCM encrypts SFace template bytes, and uses a fresh
session-scoped in-memory gallery of only currently authorized, enrolled,
consenting, non-leave cadets. Scanning requires a 2-of-3 server-side identity
vote before it calls the canonical attendance write service. Gallery expiry,
session closure, and current consent/scope checks fail closed. Manual attendance
is independent of the face service. The local-only enrollment API is
`POST /api/attendance/biometrics/volunteer/enroll`; it requires five JPEG
samples, an authenticated authorized operator, current subject-authored consent,
and the same local-runtime/database gate. The separate legacy enrollment APIs
continue to fail closed.

## Verification limits

`test_real_model_smoke.py` runs when all checked model artifacts are present;
otherwise it reports a clear skip. The smoke test verifies the detector,
recognizer and both CPU ONNX PAD sessions load and produce structurally valid
outputs from synthetic arrays. **It does not establish recognition accuracy,
liveness performance, a 3-second target, demographic fairness, or resistance to
real spoof attacks.** The MiniVision reference class index is 1 for live, and
the source's BGR 0–255 CHW preprocessing is preserved. See
`docs/biometric-provider-research.md` for license evidence and unresolved
training-data provenance risk.
