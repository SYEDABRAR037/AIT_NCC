# Private SFace service TLS and mTLS operations

**Status:** implementation and local transport tests only. No Render service, certificate, production secret, model, PAD, policy, or biometric gate was changed. Render hostname and certificate issuance are manual prerequisites.

## Trust architecture

Use independent trust roots for the two directions and for each environment:

```text
Backend (staging) -- TLS server validation --> Inference (staging)
     client cert signed by Staging Backend Client CA --------------->
     trusts only Staging Inference Server CA                         trusts only Staging Backend Client CA

Backend (production) -- TLS server validation --> Inference (production)
     client cert signed by Production Backend Client CA ------------>
     trusts only Production Inference Server CA                       trusts only Production Backend Client CA
```

The issuing CA private keys are offline/managed by the designated certificate authority and must never be stored in Git, Docker images, Render services, or on the inference host. The service trusts a dedicated client CA for that environment. It also checks the actual TLS socket peer's URI SAN and SHA-256 leaf fingerprint before creating an HTTP request. It does not accept `X-Forwarded-Client-Cert`, proxy metadata, or any other request header as the TLS identity. Staging's fixed URI SAN is `spiffe://ait-ncc/backend/staging`; production's is `spiffe://ait-ncc/backend/production`. The expected environment is set with `FACE_SERVICE_DEPLOYMENT_ENV` and must be `staging` or `production`. The existing `X-Service-Client-Id` must still match the configured application identity, and `X-Service-Secret` remains an independent authentication factor. Do not reuse a staging certificate, CA, fingerprint, or shared secret in production.

The backend TLS client uses Node's HTTPS implementation with an explicit CA bundle, client certificate, and private key; `rejectUnauthorized` remains true, default hostname/SAN checking remains active, and minimum TLS is 1.2. Supplying `ca` explicitly replaces Node's default trusted CA set. The exact private Render hostname must be in the server certificate's DNS SAN. No wildcard or guessed `.internal` SAN is accepted as a substitute for the actual address.

The face service's private entrypoint requires a server certificate/key and client CA, requires a client certificate (`CERT_REQUIRED`), and sets TLS minimum version 1.2 before serving. The TLS protocol checks the client chain and expiry; a custom Uvicorn HTTP protocol then checks the URI SAN and allowed leaf fingerprint directly from the negotiated TLS connection. Incorrect, unlisted, retired, or wrong-environment certificates are closed before HTTP routing. Private-hosted mode imported through the old plain-HTTP Uvicorn entrypoint fails closed. Local Compose and its loopback HTTP endpoint are unchanged.

### Backend client certificate identity and rotation

The inference service requires these ordinary configuration values in addition to the TLS Secret Files:

| Setting | Meaning |
|---|---|
| `FACE_SERVICE_DEPLOYMENT_ENV` | Exact environment selector: `staging` or `production`; selects the fixed expected URI SAN. |
| `FACE_SERVICE_CLIENT_CERT_SHA256` | Current authorized backend leaf certificate's lowercase, 64-character SHA-256 fingerprint, without colons. Required at startup. |
| `FACE_SERVICE_CLIENT_CERT_NEXT_SHA256` | Optional next leaf fingerprint during a planned rotation. |
| `FACE_SERVICE_CLIENT_CERT_ROTATION_OVERLAP_UNTIL` | UTC ISO-8601 deadline for the overlap, required with a next fingerprint. The deadline may be no more than 48 hours ahead. |

During the overlap, only the current and next exact fingerprints with the environment's required URI SAN are accepted. At/after the deadline, only the next fingerprint is accepted. Then promote it to `FACE_SERVICE_CLIENT_CERT_SHA256` and remove the next/deadline settings. An old fingerprint is retired after the deadline. For emergency revocation, remove the affected fingerprint from the active allowlist and restart the service; CA trust alone cannot re-authorize it. The TLS identity is checked at connection establishment, so configuration changes require a restart. Certificate expiry and chain trust remain enforced by the TLS stack. `X-Service-Client-Id` and `X-Service-Secret` are still checked by the application after TLS identity succeeds.

The identity fingerprints are leaf-certificate fingerprints, not private-key fingerprints. Derive them from the issued public certificate (for example, `openssl x509 -in backend-client.crt -noout -fingerprint -sha256` and remove colons, lowercasing the result). Never log or place private key material in environment values.

## Certificate issuance

The following is a local/controlled-CA procedure template. It does not create Render certificates. Use a separate offline CA and separate paths for staging and production. Replace `<render-internal-host>` only after an authorized operator creates the private service and copies its actual Connect → Internal hostname. Do not generate a deployment certificate against a guessed name.

### Issuance sequence

1. Create two independent CAs per environment: an **Inference Server CA** and a **Backend Client CA**. Keep CA keys offline in approved CA custody.
2. Generate the inference key and CSR in a protected issuance environment. The issued leaf certificate must have:
   - `subjectAltName = DNS:<exact-render-internal-host>`;
   - `extendedKeyUsage = serverAuth`;
   - `basicConstraints = CA:FALSE`;
   - approved key usage and strong key parameters.
3. Generate the backend client key and CSR separately. Its leaf must have `extendedKeyUsage = clientAuth` and exactly one approved URI SAN for its environment: `spiffe://ait-ncc/backend/staging` or `spiffe://ait-ncc/backend/production`. The dedicated environment client CA must sign it.
4. Export only the CA public certificates and leaf certificates/keys required by each runtime. Never export CA private keys to Render.
5. Verify certificate chains, key-to-certificate match, SAN/EKU, validity interval, and SHA-256 fingerprints before upload. Ensure private keys are readable by the service's non-root runtime user and have no group/world permissions.
6. Set a calendar/monitoring owner for renewal well before expiry. Automatic renewal is not implemented by this repository.

Example CA key creation commands (run only in the approved CA environment; not in the Render service):

```sh
umask 077
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out inference-server-ca.key
openssl req -x509 -new -key inference-server-ca.key -sha256 -days 365 \
  -subj "/CN=NCC Inference Server CA STAGING" \
  -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
  -addext "keyUsage=critical,keyCertSign,cRLSign" \
  -out inference-server-ca.crt

openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out backend-client-ca.key
openssl req -x509 -new -key backend-client-ca.key -sha256 -days 365 \
  -subj "/CN=NCC Backend Client CA STAGING" \
  -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
  -addext "keyUsage=critical,keyCertSign,cRLSign" \
  -out backend-client-ca.crt
```

Issue leaf CSRs using the organization-approved issuance process and explicit extension files. The server extension profile must include `subjectAltName=DNS:<exact-render-internal-host>` and `extendedKeyUsage=serverAuth`; the staging client profile must include `subjectAltName=URI:spiffe://ait-ncc/backend/staging`, and the production profile must include `subjectAltName=URI:spiffe://ait-ncc/backend/production`, both with `extendedKeyUsage=clientAuth`. Example signing commands are intentionally omitted here because CA policy, serial tracking, revocation database, and identity records must come from the approved CA operator. Do not hand-sign production certificates ad hoc.

### Validity, renewal, revocation, emergency replacement

- **Validity period:** pending certificate-owner approval. Suggested policy for review: short-lived leaves (for example 30–90 days) and CA lifetimes set by the authority's risk policy. These are proposals, not approved values.
- Renew leaves before expiry and deploy using an overlap: distribute new trust CA if rotating roots, deploy the new server leaf, deploy the new backend client leaf, verify non-biometric health, then remove the old root/certificate.
- This service does not implement CRL/OCSP checking or dynamic certificate reload. To revoke a credential immediately, remove its CA from the corresponding trust bundle, deploy/restart the service, rotate the application secret, and confirm the rejected identity cannot connect. For CA compromise, create a new CA pair, replace all leaf credentials, and invalidate the old roots.
- Certificate parse, key mismatch, unreadable/missing file, untrusted chain, expired certificate, and SAN mismatch must leave the request unavailable. Never relax verification to recover service.

## Render Secret Files and runtime configuration

Upload each value as a Render **Secret File** or equivalent approved secret-file store. The application container must contain no certificates or keys at build time. Render makes uploaded Secret Files available at `/etc/secrets/<filename>`.

| Service | Secret file | Runtime path / config |
|---|---|---|
| Backend staging | Staging Inference Server CA (public cert) | `/etc/secrets/face-service-server-ca.crt` → `FACE_SERVICE_SERVER_CA_FILE` |
| Backend staging | Staging backend client certificate | `/etc/secrets/backend-client.crt` → `FACE_SERVICE_CLIENT_CERT_FILE` |
| Backend staging | Staging backend client private key | `/etc/secrets/backend-client.key` → `FACE_SERVICE_CLIENT_KEY_FILE` |
| Inference staging | Staging inference server certificate | `/etc/secrets/inference-server.crt` → `FACE_SERVICE_TLS_CERT_FILE` |
| Inference staging | Staging inference server private key | `/etc/secrets/inference-server.key` → `FACE_SERVICE_TLS_KEY_FILE` |
| Inference staging | Staging Backend Client CA (public cert) | `/etc/secrets/backend-client-ca.crt` → `FACE_SERVICE_CLIENT_CA_FILE` |
| Backend production | Production Inference Server CA, backend client cert, backend client key | Same config names as staging, but independent production Secret Files and credentials |
| Inference production | Production inference server cert/key and Production Backend Client CA | Same config names as staging, but independent production Secret Files and credentials |

Backend additional settings (ordinary configuration values, not secret material):

```text
BIOMETRIC_INFERENCE_MODE=PRIVATE_HOSTED
FACE_SERVICE_URL=https://<exact-dashboard-internal-host>:<dashboard-port>
FACE_SERVICE_PRIVATE_HOSTS=<exact-dashboard-internal-host>
FACE_SERVICE_PRIVATE_PORT=<same-dashboard-port>
FACE_SERVICE_CLIENT_ID=<approved-backend-service-id>
FACE_SERVICE_EXPECTED_ID=<approved-inference-service-id>
```

The configured hostname and port must be copied from Render Connect → Internal. The private inference listener is currently port 8000. The actual hostname does not exist yet. Match `FACE_SERVICE_CLIENT_ID` to Python `FACE_SERVICE_EXPECTED_CLIENT_ID`, and match backend `FACE_SERVICE_EXPECTED_ID` to Python `FACE_SERVICE_ID`. Provision the same high-entropy `FACE_SERVICE_SECRET` value into both services using the secret manager, not a committed file.

Inference template path values are set to the `/etc/secrets/` locations above. The server process runs as UID 10001; verify uploaded key readability and restrictive mode with the actual platform secret-file mount before a service rollout. The backend TLS client rejects key files with group/world permission bits. Missing or invalid files fail closed. Do not put a private key or CA signing key in an ordinary environment variable, frontend build variable, Git file, or image layer.

The inference service also needs `FACE_SERVICE_DEPLOYMENT_ENV=staging` and the staging backend client leaf fingerprint. Production must independently set `production` and its own fingerprint. The optional next fingerprint and deadline must remain unset outside the approved, bounded rotation window. The private template is staging-oriented; it must not be used for production without a separate reviewed production configuration.

## Local TLS verification

The automated integration test creates temporary test-only server/client CAs and certificates under an OS temporary directory, starts the actual FastAPI application with its TLS/mTLS Uvicorn entrypoint bound to `127.0.0.1`, and uses the backend's Node HTTPS transport helper. The private hosted policy and secret are synthetic test process values; `BIOMETRICS_ENABLED`, model clearance, PAD clearance, and the 1:N policy remain false. The test calls only `GET /internal/health` and deletes all generated keys/certificates afterward.

From the backend worktree, after the local face-service virtualenv has its declared requirements installed:

```sh
cd backend
npm run test:biometric-private-runtime
npm run test:biometric-private-mtls
```

The current test generates a localhost SAN only for local test loopback. It does not validate a Render hostname, Render DNS, Render ingress, Render secret-file ownership, production certificate issuance, or model inference. Use an authorized staging service and only the authenticated non-biometric health route for later deployment verification.

Python regressions:

```sh
cd face-service
.venv/bin/python -m unittest tests.test_private_hosted_contract tests.test_safety_contract
```

## Rotation/revocation checklist

1. Create replacement credentials in the approved CA and secret-management process. Keep old CA trust and old leaves temporarily while transitioning.
2. Verify SAN/EKU, chain, dates, key match and private-key permissions offline.
3. Upload the new server CA to backend secret files; new client CA to inference secret files; upload new server/client leaf files and update only the approved file references.
4. Restart/redeploy the private service and backend in the approved sequence. Run the health-only mTLS checks below.
5. Remove old trust roots and files after success; rotate `X-Service-Secret` separately and confirm both services agree.
6. For emergency revocation, remove the issuing CA from the trust bundle, restart/redeploy, and test that the old client fails before considering any new credential active.
7. Record issuance/revocation owner, timestamps, fingerprints, environment, and change ticket without recording private key contents.

No automated certificate rotation, reload, CRL, or OCSP behavior is provided yet.

## Troubleshooting

| Symptom | Likely cause | Safe response |
|---|---|---|
| `PRIVATE_TLS_CONFIG_INVALID` | Missing, unreadable, non-absolute or malformed CA/cert/key path | Verify exact Secret File paths and service user access; do not switch to HTTP. |
| `PRIVATE_TLS_KEY_PERMISSIONS_INVALID` / backend config invalid | Private key readable by group/others | Correct secret-file mode/ownership through approved platform controls. |
| `UNABLE_TO_VERIFY_LEAF_SIGNATURE` / unknown authority | Wrong server CA bundle or wrong certificate chain | Confirm the correct environment-specific CA and chain. |
| `ERR_TLS_CERT_ALTNAME_INVALID` | Certificate SAN does not equal the configured internal DNS name | Issue a replacement certificate with the exact Dashboard hostname SAN; do not disable hostname checks. |
| TLS alert / handshake failure | Missing/expired/untrusted backend client certificate, wrong client CA, or incompatible TLS version | Verify client cert chain/EKU, trust bundle, validity, TLS 1.2+ and server requirement `CERT_REQUIRED`. |
| Health returns 401 | Wrong service secret or client ID | Compare secret-manager values and exact environment identity; rotate if exposed. |
| `FACE_SERVICE_IDENTITY_INVALID` | Response service ID/header not the configured inference service | Stop; verify DNS/allow-list and service identity pair. Never accept an unexpected identity. |
| Timeout / DNS failure / refusal | Wrong internal address, region/workspace mismatch, service down, or network isolation | Check Dashboard Connect → Internal, region/workspace, service status and TCP port; don't use public URL fallback. |
| Plain HTTP cannot connect | Expected behavior on private TLS listener | Use HTTPS with valid mTLS credentials; never add plaintext downgrade. |

## Render settings required later

- Private Service (`pserv`), Singapore, same NCC workspace and permitted environment as the backend; paid plan and no public URL.
- Use the exact Connect → Internal host and port in the backend allow-list and URL after service creation.
- Private service Docker command must remain `python -m app.private_server`; do not override with `uvicorn app.main:app`.
- Upload the environment-specific Secret Files listed above. Keep both Render and app-level gates false until the separate clearance/release approvals.
- No database URL/credential is passed to the inference service.
- Do not deploy or create a service as part of certificate preparation. Verify only after separate deployment authorization.

## Implemented test coverage and limits

Local integration cases: valid trusted server + authorized client, absent client certificate, client certificate from rotated/untrusted CA, untrusted server CA, wrong SAN, expired server certificate, expired client certificate, invalid service secret, incorrect backend client ID, plain HTTP attempt, timeout/unavailable server, and direct plain-Uvicorn startup refusal. Health success returns service identity while all biometric/model/PAD gates are false; no model/PAD route is called.

The service uses a dedicated client CA and checks the expected client-ID header after TLS authentication. To preserve this identity binding, each environment's client CA must be exclusive to that single backend service identity. The current ASGI application does not parse arbitrary client certificate subject fields; if the CA is ever shared across multiple callers, add explicit peer-certificate SAN/fingerprint extraction before doing so.
