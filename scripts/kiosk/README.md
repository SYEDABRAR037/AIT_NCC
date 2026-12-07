# Local NCC attendance kiosk

Run this only on the local development laptop with the existing disposable PostgreSQL 17 container and synthetic test accounts. The startup script does not create containers, run migrations, seed data, or alter database schema.

## Start and stop

After the one-time local setup, from any directory:

```sh
"$HOME/ncc-kiosk/app/scripts/kiosk/kiosk-start.sh"
"$HOME/ncc-kiosk/app/scripts/kiosk/kiosk-stop.sh"
```

Open **http://127.0.0.1:3000/login**. Login verification codes arrive in the local Mailpit inbox at **http://127.0.0.1:8025/**.

`kiosk-stop.sh --containers` also stops the existing PostgreSQL and Mailpit containers; it does not remove containers or volumes. The default stop command leaves both containers running.

For a persistent local install, the app checkout, face-service, model files, Python environment, and local configuration live under `~/ncc-kiosk`. The two environment files are `~/ncc-kiosk/config/backend.env` and `~/ncc-kiosk/config/frontend.env`, mode 600 and outside Git. The runtime never reads the former sibling Codex worktree directly. To override these locations, set `NCC_KIOSK_HOME`, `NCC_FACE_SERVICE_ROOT`, `NCC_LOCAL_ENV_FILE`, or `NCC_FRONTEND_ENV_FILE` before launching. Do not copy local secrets into this repository. Logs are written under `/tmp/ncc-kiosk-$USER/` with common credential and OTP patterns redacted.

Startup stops existing listeners only on kiosk-owned ports 3000, 5050, and 8765. It prints a warning naming the process/container and port before stopping it. It does not stop services on ports 3001 or 3002. PostgreSQL and Mailpit are found by their existing host-port mappings and started in place. Health checks require the face-service to report `model_ready: true` and `active_liveness_mode: off`.

## Parade-use checklist

- Confirm that each volunteer has granted their own explicit biometric consent and is enrolled; do not enroll anyone without consent.
- Confirm the scanner says it is ready and the correct authorized session/roster is selected.
- Face processing and templates remain on this laptop for this local volunteer setup. Do not use production or staging services or real cadet records in development tests.
- Keep manual attendance available as a fallback. Review attendance and consent before and after a parade.
- The local biometric opt-in is for volunteer testing only; it is not production clearance.
