# Local NCC attendance kiosk

Run this only on the local development laptop with the existing disposable PostgreSQL 17 container and synthetic test accounts. The startup script does not create containers, run migrations, seed data, or alter database schema.

## Start and stop

From any directory:

```sh
/Users/syedabrarahmed/.codex/worktrees/ncc-scanner-ui-ux-20261206/NCC-Web-App/scripts/kiosk/kiosk-start.sh
/Users/syedabrarahmed/.codex/worktrees/ncc-scanner-ui-ux-20261206/NCC-Web-App/scripts/kiosk/kiosk-stop.sh
```

Open **http://127.0.0.1:3000/login**. Login verification codes arrive in the local Mailpit inbox at **http://127.0.0.1:8025/**.

`kiosk-stop.sh --containers` also stops the existing PostgreSQL and Mailpit containers; it does not remove containers or volumes. The default stop command leaves both containers running.

The default ignored environment files and face-service models/venv currently live in the sibling Codex worktree `ncc-face-attendance-integration-20261205`. The scripts check these paths and fail closed if they are unavailable. If this checkout moves, point `NCC_FACE_SERVICE_WORKTREE`, `NCC_LOCAL_ENV_FILE`, and `NCC_FRONTEND_ENV_FILE` at the corresponding existing local paths. Do not copy their secrets into this repository. Local logs are written under `/tmp/ncc-kiosk-$USER/` with common credential and OTP patterns redacted.

Startup frees only the requested local application ports 3000, 3001, 3002, 5050, and 8765. If port 3001 belongs to another Docker-published service, that existing container is stopped by ID; no container is recreated. PostgreSQL and Mailpit containers are found by their existing host-port mappings and started in place.

## Parade-use checklist

- Confirm that each volunteer has granted their own explicit biometric consent and is enrolled; do not enroll anyone without consent.
- Confirm the scanner says it is ready and the correct authorized session/roster is selected.
- Face processing and templates remain on this laptop for this local volunteer setup. Do not use production or staging services or real cadet records in development tests.
- Keep manual attendance available as a fallback. Review attendance and consent before and after a parade.
- The local biometric opt-in is for volunteer testing only; it is not production clearance.
