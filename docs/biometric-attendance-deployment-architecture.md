# AIT NCC Biometric Attendance Deployment Architecture

**Status:** Proposed decision record; not an authorization to deploy or enable biometric processing

**Scope:** SFace 1:N attendance with YuNet detection and MiniFASNet PAD
**Decision:** For shared NCC operations, use a private hosted inference service reachable only by the authenticated backend. Keep the Netlify frontend and Render API pattern, with Supabase PostgreSQL as the authoritative store. Do not expose the inference service publicly. Keep every biometric and policy gate closed until its separate approvals are complete.

## 1. Current architecture and limitations

The current deployed application pattern is a browser frontend built for Netlify, an Express API intended for Render, and Supabase PostgreSQL. The frontend API base is build-configured through `VITE_API_BASE_URL`; the current staging value points to the Render API (`frontend/netlify.toml`, `frontend/src/utils/api.ts`). Vite development proxies API requests to `http://localhost:5050` (`frontend/vite.config.ts`). The browser sends its authenticated bearer token and the scanner's fresh JPEGs to the API; it does not call the inference service directly.

The inference service currently has a deliberately local-only contract:

- `backend/src/services/biometricRuntimePolicy.service.ts` requires development mode, explicit local-volunteer settings, no hosted-runtime markers, and `DATABASE_URL` and `DIRECT_URL` pointing to the same loopback PostgreSQL database.
- `backend/src/services/localFaceService.client.ts` accepts only `http://127.0.0.1[:port]`, requires a service secret, checks the SFace health response, and times out health checks after 2 seconds and inference/gallery calls after 12 seconds.
- `face-service/app/config.py` denies local-volunteer mode when hosted-runtime markers are present. `face-service/app/main.py` requires service authentication and independent biometric, model and PAD gates before processing.
- `face-service/compose.local.yaml` publishes host port `8765` only on `127.0.0.1`, mounts model files read-only, and defaults biometric/model/PAD flags to false.

Consequently, a Render API process cannot reach the inference service on an operator's laptop at `127.0.0.1`; that address resolves on the Render host itself. The API client also rejects a private HTTPS service URL and the Python service rejects hosted runtime. This is a purposeful fail-closed boundary, not a missing browser setting. Changing only `FACE_SERVICE_URL` cannot make the current architecture work.

Supabase connectivity is implemented for the hosted backend path. `backend/src/runtimeConfig.ts` validates Supabase URLs and strict TLS settings, including the pinned Supabase root CA; the staging Prisma adapter uses a pooled runtime `DATABASE_URL` and requires a separate direct `DIRECT_URL` for migrations. The local biometric runtime gate conflicts with a remote Supabase database by design, since it only permits loopback database targets. The face service has no database client and should remain without database credentials.

## 2. Options compared

| Consideration | A. Local NCC attendance workstation | B. Private hosted inference |
|---|---|---|
| Shape | Secure local frontend, local Express backend and local Python inference service on an authorized workstation. | Netlify frontend, Render Express API, private inference service on a private network, Supabase PostgreSQL. |
| Camera path | Browser camera frames go to the local API; inference remains on the same workstation. | Browser camera frames go over HTTPS to the API; API forwards them over an authenticated private connection to inference. |
| Current code fit | Face service bind and URL policy fit a single-machine local setup. Current biometric runtime also requires a loopback disposable database, so it does not fit the central Supabase roster without a reviewed runtime change. | Frontend-to-Render and Render-to-Supabase patterns already exist. The inference service's loopback-only and hosted-denial rules must be replaced by an explicitly reviewed private-hosted mode. |
| Data and trust boundary | Frames and decrypted templates can remain on the workstation, but the machine becomes a sensitive endpoint and must be managed, patched, encrypted and access-controlled. A local database would create a separate source of truth or require a new sync design. | Frames and decrypted gallery data transit from API to inference. Private networking, authenticated service identity, transport protection, strict retention and operator controls are required. DB credentials stay with the API. |
| Availability and operations | Depends on workstation uptime, local network, local database/network access, service startup and operator support. | Central operations and updates are easier to manage, but depends on private network reachability, hosted service health, regions and platform availability. |
| Multi-operator use | Suitable for one controlled station if the application and authoritative attendance data are accessible there. | Better fit for Seniors and Platoon Seniors across stations using the shared authorized roster and attendance records. |
| Main unresolved technical issue | Whether to use a dedicated local database or safely allow the local API to reach Supabase while retaining strict runtime protections. | The current loopback-only client and hosted-runtime denial must be reviewed before private service routing. Gallery routing is addressed by the atomic per-scan contract described below. |

### Option A: local workstation

This is a reasonable controlled pilot or single-station design if the complete application stack is installed and operated on a managed NCC workstation. The browser must load the frontend from that workstation (or a purpose-built local secure application) and call the local API; a Netlify page should not be expected to reach a laptop's loopback API. The Python service remains bound to workstation loopback and the backend remains its only caller.

There is a significant data architecture decision: current biometric local-volunteer mode requires a loopback database. A disposable local database is suitable only for synthetic or explicitly isolated pilot records; it does not automatically share the authoritative NCC roster and attendance with Supabase. Connecting the local backend to Supabase would require a separately reviewed runtime mode that maintains strict TLS, database target validation, authentication, authorization and the hosted/local separation. It must not be done by weakening the current gate. A local attendance appliance also needs a reviewed backup, update, incident response and central-record reconciliation plan before operational use.

### Option B: private hosted inference

This is the recommended target for shared NCC operations because the existing user, authorization, session, roster and canonical attendance records remain in the Render API/Supabase system. Deploy inference as a private service reachable only from the API over the hosting provider's private network or an equivalent private link. The browser never receives a service URL, service credential, gallery or decrypted template.

This option is **not available by configuration alone**. The current client and Python service explicitly require loopback/local-only operation, and the in-memory gallery API assumes a stable service process for gallery creation, frame verification and cleanup. The selected hosting platform and plan must be checked for private service networking, supported regions and routing behavior before implementation. If private networking is not available, do not expose the service publicly as a workaround.

## 3. Recommended architecture

For production-like multi-operator NCC use, choose **Option B: private hosted inference**, subject to model/PAD rights, policy, privacy and security approvals. This keeps authoritative authorization and attendance persistence in the existing backend and avoids making each camera workstation an independent application/database installation. It also keeps the one canonical authenticated attendance route and writer.

The inference endpoint should be a private internal service. Use authenticated service-to-service identity (prefer mutual TLS or platform workload identity; retain a rotated service secret as defense in depth where appropriate), encrypted transport, request limits and no public ingress. The inference service must have no database credentials and must not persist images, templates or per-scan identity data. Decrypted templates and frames should exist only for the bounded inference operation and be cleared on completion/error.

### Proposed component and network diagram

```mermaid
flowchart LR
  OP[Senior or Platoon Senior browser\nNetlify HTTPS origin] -->|HTTPS + user session token\n3 fresh JPEG frames + lease| API[Express API\nRender]
  API -->|Supabase TLS\nscoped database credentials| DB[(Supabase PostgreSQL)]
  API -->|Private network + service identity\nshort-lived gallery and frames| INF[Python YuNet/SFace + MiniFASNet\nprivate inference service]
  INF -->|per-frame decisions only| API
  API -->|committed attendance result\nactual cadet identity| OP
```

The diagram describes a future target. It does not imply current connectivity, model clearance, or biometric processing approval.

## 4. Authentication, authorization and data boundaries

1. The browser authenticates to the existing API. `authenticateToken` verifies the session-bound JWT and reloads the current account (`backend/src/middleware/auth.middleware.ts`). Do not authenticate the face service with the browser token.
2. The attendance route permits scanner roles and the controller rechecks the current active operator record, role, session scope, active session, lease owner/token and lease expiry (`backend/src/routes/attendance.routes.ts`, `backend/src/controllers/biometricRosterIdentification.controller.ts`, `backend/src/controllers/attendanceLifecycle.controller.ts`). The eligible roster and 1:N gallery are derived from server records.
3. Only current active SFace enrollments bound to active subject-authored `ATTENDANCE_1_TO_N` consent, current policy version/hash and expected provider/model/descriptor metadata are eligible (`backend/src/services/biometricSFaceRosterTemplates.service.ts`). The client cannot nominate the cadet or authorized roster.
4. The API decrypts templates and sends only the per-session/per-scan inference material to the private service. The inference service returns decisions, not a trusted attendance write. The backend applies the scan-wide spoof veto and matching consensus, then calls the canonical attendance writer.
5. The writer rechecks exact enrollment, consent, template fingerprint, operator/session scope and lease in the attendance transaction; duplicate protection remains at the database/write boundary (`backend/src/controllers/attendance.controller.ts`). The browser receives the matched identity only after the writer succeeds.
6. Manual attendance remains an independent authorized fallback. Provider/network errors must never become a biometric success, and the API must continue to return a clear unavailable response.

Service authentication should use a secret stored only in API and inference service secret stores, rotated without logging. A private URL is not authentication. Restrict inbound inference traffic to the API identity/network policy, enforce TLS/mTLS or the platform's equivalent, cap body and frame size, and use short timeouts. Do not place database credentials in the face-service container.

## 5. Startup and deployment sequence

### Option B target sequence

1. Complete institutional policy, model/checkpoint rights, PAD suitability, privacy, retention/deletion and evaluation approvals. No biometric gate is opened before these approvals.
2. Build an immutable inference image from reviewed source and approved artifacts; mount artifacts read-only and verify manifest hashes at startup. Keep the service private and without a database connection.
3. Provision private service identity, network policy and secrets. Confirm the API can resolve and reach only the private inference endpoint from the deployed backend environment.
4. Update the backend service client/runtime configuration to support an explicit private-hosted mode with service authentication, TLS, timeouts, health validation and hosted runtime checks. Preserve local-only behavior as a distinct mode; do not make the hosted mode an implicit fallback.
5. Configure the Render API with Supabase pooled `DATABASE_URL`, dedicated direct `DIRECT_URL` for controlled migrations, and the pinned CA/TLS settings already required by `backend/src/runtimeConfig.ts`. Keep database credentials only on the API. Apply any reviewed migration through the separately approved deployment process; this ADR makes no migration request.
6. Keep the Netlify frontend pointed at the HTTPS API. Confirm CORS accepts only intended application origins and no browser request targets the inference service.
7. Start inference and verify authenticated readiness metadata, then start the API and verify its private-service health check. Health checks may load model artifacts only after the appropriate independent gates; health readiness alone is not authorization to process real people.
8. Run synthetic contract, authorization, concurrency and failure tests in the approved environment before a controlled volunteer evaluation. Keep manual attendance available throughout rollout.

### Option A local workstation sequence

Install the frontend, API, local inference service and either a disposable local database or a separately approved central-database connectivity mode on one managed workstation. Bind the service/API to loopback or a restricted workstation interface, use local TLS where the browser origin requires it, and keep the inference service on loopback. Start the database/API, then inference, then the local frontend. Verify service authentication, database target, session scope and lease before enabling a separately approved pilot. This path does not currently provide shared central records unless the database design is separately resolved.

## 6. Failure handling, recovery and latency

- API health checks for SFace use a 2-second timeout; the atomic scan request uses a 12-second timeout (`backend/src/services/localFaceService.client.ts`). These bounds are for local development and need operational review against private-network latency and model load time.
- The controller fails closed when the provider is unavailable, rejects spoofed/invalid/ambiguous matches, and clears request-local frames/descriptors. The Python service receives the bounded gallery and all three frames in one request and clears its request-local copies on success or error on a best-effort basis. No attendance success should be shown until the canonical writer commits.
- Session leases are database-backed and refreshed by heartbeat. Lease/session failures reject a scan. Preserve the current duplicate-safe writer; after a network timeout with uncertain outcome, the client should refresh session state and handle duplicate responses rather than blindly treating a retry as a new attendance write.
- Do not add automatic retries that could repeat expensive inference or obscure a committed attendance outcome. If retry is later added, bound it and keep the attendance operation idempotent.
- The current scanner uses a continuous capture loop and resets after a short result display. No scan-to-confirm performance measurement exists in this audit. The approximately three-second goal is a target only; measure median and p95 from stable face presentation through committed attendance on intended cameras, network, backend and inference hardware. Include cold-start/model-load and degraded-network measurements.
- **Request-scoped biometric memory:** an atomic request removes cross-request gallery affinity and session state. It does not remove the need for private network transport, per-request service authentication, bounded payloads, memory clearing, concurrency/resource limits and operational review before hosted deployment. Python/NumPy may retain allocator copies, so explicit buffer zeroing is best-effort rather than a physical-memory erasure guarantee.

## 7. Phase 4 implementation and configuration contract

The backend now recognizes `BIOMETRIC_INFERENCE_MODE=LOCAL_LOOPBACK` and the explicitly hosted `PRIVATE_HOSTED` mode. `PRIVATE_HOSTED` requires production mode, a hosted Render marker, HTTPS, an exact private hostname allow-list, a `.internal` DNS suffix, default TLS certificate/hostname verification, a 32-character service secret, and matching backend/service identity identifiers. A private mode never falls back to the local endpoint. The local loopback database checks are unchanged. The face service has a separate private-service image and a Render Private Service template; the template is not deployed or ready to apply because its service/workspace/region/plan fields are placeholders.

The authenticated `GET /internal/health` contract returns only availability, `sface-atomic-v1`, and the configured service ID without loading models. Private inference requests also include the configured backend client ID and require the expected face-service identity response header over HTTPS. `GET /internal/ready` is separate and remains behind the service and model/PAD clearance checks. The existing policy, biometric, model, and PAD gates remain closed. No private network connection has been tested.

### Configuration contract (values are placeholders, not changes to hosted settings)

| Backend API | Private inference service |
|---|---|
| `BIOMETRIC_INFERENCE_MODE=PRIVATE_HOSTED` | `FACE_SERVICE_MODE=private-hosted` |
| `FACE_SERVICE_URL=https://<approved-private-host>.internal` | `NODE_ENV=production` and Render-provided service markers |
| `FACE_SERVICE_PRIVATE_HOSTS=<exact-host>` | `FACE_SERVICE_ID=<reviewed-id>` |
| `FACE_SERVICE_PRIVATE_DNS_SUFFIX=.internal` | `FACE_SERVICE_EXPECTED_CLIENT_ID=<backend-id>` |
| `FACE_SERVICE_CLIENT_ID=<backend-id>` | `FACE_SERVICE_SECRET=<same-rotatable-secret>` |
| `FACE_SERVICE_EXPECTED_ID=<service-id>` | `FACE_MODELS_DIR=/srv/face-service/models` mounted from an approved read-only artifact source |
| `FACE_SERVICE_SECRET=<same-rotatable-secret>` | `BIOMETRICS_ENABLED=false`, `FACE_MODEL_ARTIFACTS_CLEARED=false`, `PAD_MODEL_ARTIFACTS_CLEARED=false` until separately approved |

The backend has strict TLS certificate and hostname verification through the Node HTTPS client defaults. It rejects an explicitly disabled Node TLS verifier and redirects, and the configured host must match both the explicit host list and internal DNS suffix. This implementation does not provide mutual TLS or a workload-identity broker; the Render TLS certificate identity plus a shared secret and configured client/service IDs are the proposed service identity controls. If the chosen Render private address cannot present a certificate trusted for that hostname, a reviewed private TLS termination design is required before connecting the services. The face-service definition contains no database variables. Model artifacts are not included in the image or repository; after rights approval, an operator must provide them read-only at the configured path and verify the pinned hashes.

| Area | Required next-phase change |
|---|---|
| Backend provider mode | Implemented as explicit local/private runtime parsing. The hosted endpoint hostname and private DNS suffix must be established in a reviewed Render environment; local loopback database checks are preserved. |
| Backend inference client | Implemented strict private HTTPS destination validation, native TLS verification, client/service identity checks, bounded timeouts and authenticated health. Secret rotation procedure and deployed connectivity remain operational prerequisites. |
| Inference API/gallery lifecycle | Implemented locally as `POST /identify-roster`: one bounded request carries the server-derived gallery and three frames and returns three strict per-frame decisions. Keep service auth, pre-parse size limits, no public docs and no persistence; verify it with mocked contract and concurrency tests. |
| Inference runtime mode | Implemented separate Python local/private modes and `face-service/render.private.template.yaml` plus `Dockerfile.private`. The local Compose host port remains loopback-only. Replace template placeholders only after manual Render capability and network checks. |
| Backend startup and deployment | Review `backend/src/server.ts`, provider startup validation, Render service settings and private-network configuration. Do not set provider/model/PAD/policy gates in this implementation phase. |
| Database connectivity | Preserve `backend/src/runtimeConfig.ts` strict Supabase TLS and CA validation. Decide and document pooled `DATABASE_URL`, direct `DIRECT_URL`, connection limits and network allow-list/equivalent controls for the selected backend host. Do not give DB access to inference. |
| Frontend | Keep `frontend/src/utils/api.ts`, `frontend/netlify.toml`, and the scanner API contract aimed only at the backend. Any frontend changes should be limited to clearer offline/unavailable status or approved origin configuration; do not send inference credentials or direct calls to the inference service. |
| Operations | Still required: verify private DNS/routing, private ingress, certificate issuance/hostname, network ACLs, secret rotation, model artifact mounting/checksum verification, service health/alerts, log redaction, resource limits, retention, incident response and rollback. |

## 8. Migration plan from Netlify / Render / Supabase

1. Keep the current Netlify → Render → Supabase data path for ordinary application use and manual attendance.
2. Provision a private inference service in a network reachable only from the backend; first validate routing and authentication with a non-biometric health/contract check while gates remain closed.
3. Validate atomic request behavior, resource limits and private-service availability before selecting replica count or autoscaling. No service/session gallery state should exist across requests; service loss must fail closed.
4. Release a backend change with an explicit deployment mode, strict private endpoint validation, service authentication and unchanged user/session/consent/write checks. Retain a reversible configuration path to provider-unavailable/manual mode.
5. Keep policy publication, provider, model and PAD gates closed until approvals and artifact clearance. Then use a separately authorized adult-volunteer test and approved evaluation protocol before any NCC pilot.
6. Maintain manual attendance as the operational fallback through rollout. Roll back to manual mode on inference/network health failure; do not route around authorization or privacy gates.

For a workstation pilot, use a separate approved local environment and disposable data first. Do not point local tests at existing NCC, staging or production records. A later connection to central Supabase requires an explicit decision about local inference authorization with remote DB access, TLS, network restrictions and audit controls.

## 9. Risks, unresolved decisions and prerequisites

- **Model and PAD clearance:** exact weights, rights, training-data provenance and PAD evaluation remain unresolved. No artifacts should be loaded for real processing until cleared.
- **Policy and privacy:** 1:N policy publication remains false. Institutional decisions for retention, deletion, responsible contact, access, incident/grievance handling and minors must be resolved and approved.
- **Network product capability:** confirm that the selected hosting plan supports private API-to-inference connectivity, required TLS/workload identity, region placement and stable routing. This document does not assume a particular Render feature or plan.
- **Request resource exhaustion:** validate bounded atomic gallery/frame sizes, per-instance concurrency and memory limits under synthetic load before hosting/scaling.
- **Supabase network rules:** validate outbound connectivity, TLS CA configuration, connection pooling/limits and any database network restrictions from the chosen API host without exposing credentials or opening unnecessary ingress.
- **Operational threat model:** decide workstation management (Option A), or private service trust boundary and operators (Option B), plus logging, access review, retention/deletion, incident response and recovery responsibilities.
- **Latency:** approximately three seconds is unmeasured. Hardware, service region, camera, network, roster size and model initialization all affect the result.
- **Privacy/data residency:** approve where frames and decrypted templates may be processed and for how long they may remain in memory, including crash dumps and platform observability.
- **Local pilot scope:** decide whether a local pilot uses only synthetic identities or an approved adult volunteer, and how its data is isolated and deleted.

## 10. Phased implementation and test plan

1. **Architecture prerequisite:** select local-workstation pilot or private-hosted target; document threat model, network/data flow, data residency, operator responsibility, service identity, gallery strategy and recovery.
2. **Rights and policy:** clear exact YuNet/SFace/MiniFASNet artifacts and training-data rights; approve and publish the exact 1:N policy and retention/deletion procedures. Keep gates closed until all approvals are documented.
3. **Transport and boundary work:** implement the selected explicit runtime mode, private service authentication/TLS, request limits and deployment health checks. Test unavailable service, invalid identity, timeouts and secret rotation without biometric inference.
4. **Gallery lifecycle:** implement atomic per-scan operation or rigorously validated instance affinity/cleanup; test concurrent scans, restarts, expiry and cross-session isolation with synthetic embeddings.
5. **Synthetic application integration:** run route/controller and disposable PostgreSQL tests for role scope, current consent/enrollment binding, spoof veto, session/lease expiry, duplicates and canonical attendance persistence. No real inference.
6. **Controlled technical validation:** after approvals, use one separately consenting adult volunteer and isolated approved database; evaluate actual recognition/PAD, failure cases, deletion/withdrawal and latency. No NCC cadet data for initial testing.
7. **Operational pilot review:** review security, privacy, fairness/performance, incident response, manual fallback and measured reliability before any operational NCC enablement.

## Decision summary

Choose **private hosted inference** for the shared operational system, provided private networking and a safe atomic gallery design are implemented and independently reviewed. Keep the local Compose service as a loopback-only development/pilot tool. The existing system is not ready for either real inference or deployment of biometric attendance: runtime modes, private routing, gallery affinity, model/PAD rights, policy and performance evaluation still block that step. Manual attendance remains the usable fallback.
