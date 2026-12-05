# Single-PC local deployment kit (review draft)

This package is a local installation scaffold, not a validated production installer. It uses PostgreSQL 17 and Mailpit in Docker; application processes remain on the host. Manual attendance works without biometric configuration. Tracked/local example settings keep biometrics off.

## Prerequisites

- macOS or Linux, Docker Compose v2, Node.js version in `.nvmrc`/package engines, Python 3.11+, and Caddy for optional LAN HTTPS.
- Do not use production credentials or data. Reserve a local PC and use synthetic or consenting volunteer data only after institutional approval.
- Never expose PostgreSQL or the face-service on the LAN. The compose database and Mailpit ports bind to loopback.

## First start

1. Copy `.env.ncc-local.example` to ignored `.env.ncc-local`; generate a long random database password locally and URL-encode reserved URL characters. Set the database name/user to unique `ncc_local_test_...` values consistently. Keep the file mode 600.
2. Run `chmod +x scripts/ncc-local-*.sh` and `scripts/ncc-local-start.sh`. The script checks the local confirmation, database name prefix, loopback URL and PostgreSQL major version, then deploys the repository migrations to this new local database only.
3. Install backend dependencies with `cd backend && npm ci`; build with `npm run build` before service start. Install face-service requirements in its `.venv` and run `python scripts/download_models.py` only after reading its pinned model/license documentation. Real model activation stays opt-in and outside this default kit.
4. Build and run frontend locally: `cd frontend && npm ci && npm run build && npm run preview -- --host 127.0.0.1`. Open the URL Vite prints. Mailpit UI: http://127.0.0.1:8025.
5. Health script: `scripts/ncc-local-status.sh`. Its HTML view is `scripts/ncc-local-health.html`; serve it on localhost if desired.
6. Stop: `scripts/ncc-local-stop.sh`. It retains the named database volume.

## First administrator

After migrations complete, create the first ANO interactively (never use public production registration): `set -a; source .env.ncc-local; set +a; cd backend; npm run create:local-ano`. The script requires `NCC_LOCAL_FIRST_ADMIN=true`, `NCC_ALLOW_UTILITY_DATABASE=true`, an explicit loopback utility URL, and a database named `ncc_local_test_*`; it refuses if an admin already exists. Use a reserved `.test` email and a unique password. Password input is hidden and no password is written to a file.

## Reboot and backups

For Linux, review and install `ops/single-pc/ncc-local.service`, `ncc-backup.service`, and `ncc-backup.timer` after changing `/opt/ncc` to the installation path, creating a restricted `ncc` OS account, granting it the required Docker access, and copying the ignored environment file with mode 600. `Restart=always` restarts the local app group after reboot or process failure. For macOS, install a LaunchAgent that runs `scripts/ncc-local-run.sh` at login with `KeepAlive=true`; keep the environment file in the repo and do not copy secrets into the plist. Automatic reboot behavior has not been exercised in this environment.

## LAN / HTTPS caveat

Camera access on phones requires HTTPS. Install Caddy on the host, set a local DNS/hosts entry `ncc.local` to the PC LAN address, build the frontend with an explicit same-origin API base, and run Caddy with `ops/single-pc/Caddyfile`. Caddy's local certificate authority must be installed/trusted on each device. Restrict the PC firewall to the NCC LAN and only allow TCP 80/443; keep DB 55432, backend 5050, mail 1025/8025, and face-service 8765 off the LAN. The current volunteer biometric gate is loopback-specific; phone/LAN biometric enrollment is therefore NOT supported by this scaffold and must not be enabled by weakening that gate. Use manual attendance from the kiosk until a separate reviewed secure-network design is implemented.

## Backup and restore

Linux timer example is included. macOS users must schedule `scripts/ncc-local-backup.sh` with launchd after validating permissions. The backup script writes a mode-600 custom-format dump under ignored `backups/`. Test restore using a unique new database name: `scripts/ncc-local-restore-new-db.sh backups/<dump>.dump ncc_local_restore_<unique-suffix>`. The restore script refuses the configured original DB name and verifies PostgreSQL 17. Inspect counts and application login in the restored database before relying on the backup. Never restore over the live database. Backup/restore scripts and the timer have not yet been run against a database in this package.

## Security and operational blockers

- Linux systemd service/timer examples are included but not installed; macOS LaunchAgent instructions are guidance only. Log rotation is not implemented; configure journald or a restricted logrotate policy before extended operation.
- The Caddy and restore procedures have not been executed end-to-end on both macOS and Linux. This package cannot be called a complete handover installer until those acceptance tests pass.
- Face-service should remain bound to loopback and accessible only to backend processes. Do not expose its diagnostic or verification endpoints directly.
