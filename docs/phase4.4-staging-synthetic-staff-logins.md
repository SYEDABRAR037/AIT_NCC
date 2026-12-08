# Phase 4.4 staging synthetic staff logins

This create-only path adds exactly two reserved test identities to the pinned staging database:

| Role | Login username | Email |
|---|---|---|
| SENIOR | `senior.test` | `senior.test@ncc.local.test` |
| ADMIN_ANO (read-only test) | `admin.ano.test` | `admin.ano.test@ncc.local.test` |

It does not select, update, delete, or assign the existing Cadet or Platoon Senior rows. The Senior receives no cadet assignment. The Admin identity receives no platoon or assignment records.

## Safe execution

Use the already-protected `backend/.local/staging-officers-provisioning.env` file and its pinned project, target, and CA settings. Set its Senior email key to the reserved synthetic Senior email above. Keep the file and parent directory private. Never put the database password or generated credentials in source control or chat.

From `backend/`, first run the read-only preflight:

```sh
npx ts-node src/scripts/provisionStagingSyntheticStaffAccounts.ts --preflight-only
```

Proceed only if every check passes and the final verdict says `READY FOR TWO SYNTHETIC STAFF ACCOUNTS`. Then run the same script without arguments to create the accounts. It rechecks database identity, schema, migration state and identifier collisions inside the create transaction. It refuses any collision and never updates existing users.

Generated passwords are written once to the ignored, mode-600 file `backend/.local/staging-staff-login-credentials.txt`. If that file already exists, provisioning stops; the script never replaces it or resets passwords.

## Login and Admin restrictions

The staging password-only setting is limited to the exact synthetic SENIOR, PLATOON_SENIOR and read-only ADMIN_ANO identities on the pinned Render staging service. It requires `NCC_SYNTHETIC_PASSWORD_ONLY_LOGIN_ENABLED=true` and `NCC_SYNTHETIC_PASSWORD_ONLY_EXPECTED_SERVICE_ID=srv-dc2j1eec6qcc73f6i8t0`. All other accounts retain the existing OTP login flow. Do not enable these settings on production or preview runtimes.

The synthetic Admin can read only its own `/api/auth/me` identity and the aggregate-only `/api/admin/dashboard`. The dashboard omits audit records and personal details. All other authenticated API routes—including every mutation endpoint and per-person listing—are denied for this exact test identity. It is not a general-purpose Admin account.

Keep Admin testing limited to this staging path. Do not use the account to review or change real cadet records.
