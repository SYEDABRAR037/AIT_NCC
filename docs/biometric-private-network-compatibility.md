# Private-hosted SFace network compatibility

**Review date:** 12 December 2026
**Status:** Static source and documentation review only. No Render Dashboard, service, DNS, TLS handshake, or hosted runtime was accessed.

## Decision summary

Render's documented private address is the service's Dashboard **Connect → Internal** hostname and listening port (documented example: `elasticsearch-2j3e:9200`; common format `<service-name>-<hash>:<port>`). There is no universal `.internal` suffix. For this repository, the container listens on port `8000`; the actual host is unavailable because no inference service exists yet. Obtain that hostname only after the private service is provisioned.

The current backend client previously required a `.internal` suffix and either no port or port 443. That rejects Render's documented host-and-port form and this service's port 8000. This task changes the client to require an exact hostname allow-list and an explicit exact port, while rejecting public `*.onrender.com` addresses and Render-reserved ports. The test uses a clearly synthetic host and does not claim that a Render hostname exists.

**TLS/mTLS is implemented and locally tested, but Render connectivity remains unverified.** The private Docker image uses a TLS-only Uvicorn entrypoint requiring client certificates; Node presents its client certificate and validates the private server CA and hostname. Render service creation, exact hostname, certificates, secret files, private DNS, and hosted health checks remain manual prerequisites. `X-Service-Secret` remains an additional application-authentication layer. No TLS checks were weakened.

## Current source findings

| Area | Current source behavior | Finding |
|---|---|---|
| Backend runtime gate | `biometricRuntimePolicy.service.ts`: PRIVATE_HOSTED requires production, `RENDER`, `RENDER_SERVICE_ID`, and biometric runtime enablement for inference. | Hosted inference remains explicitly gated. No configuration or clearance gate was opened. |
| Backend destination | `localFaceService.client.ts`: HTTPS only, exact hostname allow-list, rejects IP/loopback, no redirect following, validates configured server CA/hostname, presents client certificate, checks `X-Face-Service-Id`, and sends service-secret/client-ID headers. | Exact allow-list and identity checks are retained. URL must include `FACE_SERVICE_PRIVATE_PORT`; TLS/mTLS is locally tested but not Render-tested. |
| Face-service mode and IDs | `face-service/app/config.py`: hosted mode requires production Render markers. Service and expected client IDs use `[A-Za-z0-9][A-Za-z0-9._-]{2,63}`. | Backend uses the same ID regex for hosted client/service IDs. The configured backend client ID must equal Python's expected client ID; backend expected service ID must equal Python's service ID. |
| Face-service listener | `Dockerfile.private` starts `app.private_server` on `0.0.0.0:8000`. | TLS 1.2+, server certificate/key, and required client CA are mandatory. Direct plain-HTTP Uvicorn startup fails closed in private-hosted mode. |
| Template | `render.private.template.yaml` uses `type: pserv`, has no public web service declaration or DB credentials, and points to `Dockerfile.private`. | It now pins Singapore and leaves the paid compute plan as a benchmarked manual value. Removed the unsupported private-service HTTP `healthCheckPath`; Render Private Services use TCP health probes. |
| Local Compose | `compose.local.yaml` publishes `127.0.0.1:8765:8000` and mounts model directory read-only. | Local-only binding remains unchanged. |
| Model files | Pinned hashes and runtime checksum validation are in `app/model_identity.py` and `app/face_pipeline.py`. | No model binaries are added by this task. Template has no model volume. Render persistent disks are not documented with a read-only mount option; require an artifact/image approach or process-level read-only file permissions and verify hashes at startup. |

### Address, protocol, and port

- **Hostname format:** Render documents an internal service hostname, with an example in `<name>-<suffix>` form. The precise value must be copied from the service's Connect → Internal details; no made-up or guessed hostname is acceptable. The documented private address is used by services sharing the same workspace and region ([Render Private Network](https://render.com/docs/private-network), [Private Services](https://render.com/docs/private-services)).
- **Protocol:** The application design requires `https://`. Render supports private protocols, but its managed TLS certificates are for an `onrender.com` service subdomain or configured custom domain. A Private Service has no public `onrender.com` subdomain; the cited documentation does not establish managed TLS issuance for the internal hostname ([Render TLS](https://render.com/docs/tls), [Private Services](https://render.com/docs/private-services)).
- **Port:** The service process listens on TCP 8000. Render permits private services to listen on almost any port except 18012, 18013, and 19099. The API's URL port and `FACE_SERVICE_PRIVATE_PORT` must be the exact service port confirmed in the Dashboard. Render's actual internal port is still a manual prerequisite ([Private Network](https://render.com/docs/private-network)).
- **DNS suffix:** No fixed `.internal` suffix is documented. The old suffix check was incompatible and has been removed. The exact allow-list remains mandatory; public `onrender.com` hostnames remain rejected.
- **Service identities:** ID syntax is consistent across TypeScript and Python. Provision values as a pair: API `FACE_SERVICE_EXPECTED_ID` == inference `FACE_SERVICE_ID`; API `FACE_SERVICE_CLIENT_ID` == inference `FACE_SERVICE_EXPECTED_CLIENT_ID`. `X-Service-Secret` must match, be high entropy, and be rotated independently. Identity headers are not a substitute for authenticated TLS.

## TLS and service identity design

### Recommended target

1. Issue a short-lived private-CA server certificate with the **exact Render internal hostname** in `subjectAltName` (DNS SAN). Do not use a guessed suffix or the service display name alone.
2. Configure Uvicorn to serve TLS on the chosen private port. Continue to bind inside the container to `0.0.0.0`; no public service ingress is added.
3. Configure the backend Node HTTPS client with the environment-specific server CA, backend client certificate, and client private key from Render Secret Files. The explicit `ca` option replaces Node's default trust set; do not rely on `NODE_EXTRA_CA_CERTS` or use it as a substitute for the client certificate. Keep TLS chain and hostname/SAN verification enabled.
4. Add mTLS: issue a client certificate to the backend and configure Uvicorn to require a client certificate chaining to a dedicated client CA. Restrict the cert to the backend service identity and rotate it. Keep `X-Service-Secret` as a separate application-level check.
5. Store CA certificates, server key/cert, and client key/cert as Render Secret Files (runtime path `/etc/secrets/<filename>`); keep private keys out of the image, Git, logs, and environment text. Render documents secret-file runtime availability and a combined 1 MB limit per service/environment group ([Render Environment Variables and Secrets](https://render.com/docs/configure-environment-variables)).
6. Rotate with an overlap window: trust old and new CA during migration, deploy server certificate, deploy client certificate, verify both, then remove old trust and revoke old credentials. Rotate the service secret separately; never echo these values into logs.

### Remaining deployment gap

- Private CA certificates, server/client leaves, and Render Secret Files do not exist.
- The Render hostname is unknown because no private inference service exists. Production SAN issuance cannot yet be done.
- Backend client ID is checked after mTLS; keep each environment's client CA exclusive to its backend service identity.
- Code-level TLS/mTLS passed local tests, but Render requests remain blocked until Dashboard and certificate prerequisites are satisfied.
- Redirect following remains disabled (`redirect: 'error'`). Timeout and identity failures fail closed. There is no public endpoint fallback.

## Render service configuration

| Setting | Required decision |
|---|---|
| Service type | `pserv` Private Service; no public URL. Render Private Services are not reachable from the public internet. |
| Workspace/environment | Same NCC workspace and mutually permitted environment as the calling API. Render private network membership is shared by workspace+region unless environment network isolation is configured. |
| Region | Singapore, matching the provided backend deployment facts. The template now sets `region: singapore`. |
| Plan | Paid plan. The template uses `2c-4g` (2 CPU/4 GB) as a starting point for connectivity/resource evaluation, not as a validated operational or production size. Measure model-memory and latency before approval. Render's Blueprint plan table lists `2c-4g` for Private Service / Background Worker plans. |
| Build | `rootDir: face-service`, `dockerfilePath: Dockerfile.private` (relative to rootDir). No other build context is currently declared. Validate in a non-deploying Blueprint review before use. |
| Listener | Container binds `0.0.0.0:8000`; Dashboard Connect must confirm the service address and port 8000. TCP health check only. |
| Public ingress | None for `pserv`. Do not convert this to `web`. |
| Models | No binaries or model directory are included. Artifact source/permissions and checksum verification are prerequisites. Do not assume a Render disk has a read-only mount mode; current disk docs describe persistent disks but do not document read-only mounts ([Render Disks](https://render.com/docs/disks)). |
| Database | No database URL or DB credentials belong on the inference service. It receives one bounded atomic request from the API and returns decisions; the backend owns authorization and persistence. |
| Clearance | Keep all model, PAD, policy, and runtime gates false. Template values remain false. |

Render permits `pserv` and its Docker runtime; `healthCheckPath` is web-service-only in the Blueprint specification. Private services support default TCP checks, not HTTP health checks. This template's invalid `healthCheckPath: /health` was removed ([Blueprint Specification](https://render.com/docs/blueprint-spec), [Health Checks](https://render.com/docs/health-checks)). The documented plan table identifies `2c-4g` as a paid 2 CPU / 4 GB plan ([Blueprint plan options](https://render.com/docs/blueprint-spec#plan)).

## Backend plan and availability

- Render documents that Free web services **can send** private-network requests to paid services in the same region, but cannot receive private-network traffic. Thus the reported Free Singapore backend can initiate a private request in principle if it is in the same workspace/network and Singapore; this does not establish that the current TLS stack or service route works ([Free plan](https://render.com/docs/free), [Private Network](https://render.com/docs/private-network)).
- Free web services spin down after 15 minutes without inbound traffic and typically take about a minute to wake. They can also restart, have no persistent disk, and Render says not to use Free for production. This makes them unsuitable for an operational attendance service even though outbound private requests are allowed ([Free plan](https://render.com/docs/free)).
- Recommendation: use a paid backend plan for operational use and a separately paid staging backend for private-network integration testing. Keep the existing production and staging plans unchanged until authorized. Paid staging avoids cold-start confounding in the TLS/connectivity tests; it is not a substitute for model clearance.
- Size the API and private inference service only after measuring peak request memory, gallery bounds, model memory and concurrency. The template's `2c-4g` is a paid evaluation starting point, not an approved production size. A private inference service must use paid compute. No three-second latency claim is made.
- Singapore is a supported Render region; Render private networks are region-specific, so both services must be in Singapore ([Render Regions](https://render.com/docs/regions), [Private Network](https://render.com/docs/private-network)).

## Non-biometric deployment verification plan

For Render, run this only after a private service and certificates exist. Use only authenticated `GET /internal/health`; do not call readiness, model, PAD, enrollment, or identification routes. Local TLS/mTLS tests were run separately with synthetic certificates.

1. From the backend service shell/runtime, resolve the exact Dashboard internal hostname using the OS resolver; record only host and resolution success, not secrets.
2. Check TCP reachability to the Dashboard port (expected 8000 from this Dockerfile). Confirm timeout behavior and no public address is used.
3. Request `https://<dashboard-internal-host>:<dashboard-port>/internal/health` with normal Node TLS verification. Verify chain trust against the configured private CA and SAN hostname validation. Test an incorrect SAN and untrusted CA; both must fail.
4. Test mTLS with the correct backend client cert, then absent, expired, and wrong-client certificates; only the correct certificate may reach the application.
5. Test valid `X-Service-Secret` and client ID. Wrong secret/client ID must receive an authentication failure. An unexpected `X-Face-Service-Id`/JSON `service_id` must be rejected by the backend.
6. Verify deadline/timeout and service-unavailable cases fail closed without fallback or attendance writes.
7. From outside Render private networking, confirm the private service has no public ingress. Check its service type and absence of public URL in Dashboard.
8. Confirm that `/internal/health` returns only service availability and contract identity; confirm no model or PAD load occurred and no model readiness endpoint was called.
9. Remove only temporary test credentials according to the approved rotation procedure; no credentials should appear in test output.

No test in this task contacted Render or performed a health request.

## Manual Dashboard prerequisites

Before any future connectivity test, an authorized operator must:

1. Confirm the backend and intended private inference service belong to the same NCC workspace and network-permitted environment, both in Singapore.
2. Create the private service only after separate authorization; this task did not create one. Choose a paid size after evaluation.
3. Copy the exact internal hostname and port from the Private Service Connect → Internal panel. Never infer a value from the proposed service name.
4. Configure the backend allow-list with exactly that hostname and set `FACE_SERVICE_URL=https://<exact-host>:<exact-port>` plus matching `FACE_SERVICE_PRIVATE_PORT`. No public `.onrender.com` destination.
5. Approve and provision private CA, server certificate, backend client certificate, client trust CA, private keys, `X-Service-Secret`, and matching service/client identities as secret files or approved secret values. Certificate SAN must equal the exact Render hostname.
6. Upload environment-specific Secret Files and verify permissions. Confirm the implemented TLS/SAN/mTLS path from the actual staging backend before any inference gate change.
7. Decide artifact delivery and access control. Do not add model binaries until model/checkpoint rights are cleared; verify pinned SHA-256s when artifacts are eventually approved.
8. Keep all model, PAD, policy, and biometric feature gates false pending their independent approvals.

## Files changed for compatibility

- `backend/src/services/localFaceService.client.ts` and `backend/src/services/privateFaceServiceTls.client.ts`: exact hostname/port pinning, explicit server CA, client credentials, TLS 1.2 minimum, and no redirect following.
- `backend/src/__tests__/biometric-private-runtime.test.ts` and `backend/src/__tests__/biometric-private-mtls.integration.test.ts`: synthetic config and local TLS/mTLS integration; no Render hostname used.
- `face-service/render.private.template.yaml`: pins the confirmed Singapore region, selects a paid 2 CPU / 4 GB evaluation starting plan (not a validated production size), and removes the unsupported HTTP health check.
- `face-service/app/private_server.py` and `face-service/Dockerfile.private`: TLS-only private Uvicorn entrypoint.
- `face-service/README.md`: updates private TLS behavior.
- `docs/biometric-private-mtls-operations.md`: certificate/secret operations.
- `docs/biometric-private-network-compatibility.md`: this decision record.

No frontend source, database, Render service, environment variable, model gate, or production setting was changed.
