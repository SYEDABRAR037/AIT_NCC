# Private SFace Staging Deployment Preflight

**Status: local implementation/preflight only.** No Render service, plan, environment variable, Secret File, database, or deployment was changed. Biometric, provider, model, PAD, and 1:N policy gates remain closed. Render connectivity has not been tested.

## Current architecture and staging assumptions

- Frontend: Netlify. It must not connect to the inference service.
- API: Express on Render. Reported staging service: `ait-ncc-backend-staging`, Singapore, Free. The API makes private inference requests; the browser does not.
- Database: Supabase PostgreSQL. The inference service receives no database URL or database credentials.
- Inference: planned Render Private Service in Singapore, using the TLS entrypoint in `face-service/app/private_server.py`. No such service currently exists.
- Inference listener in the template: `0.0.0.0:8000`, TLS 1.2+, client certificates required. The service template is `pserv`, has no public URL, and is configured with a provisional paid `2c-4g` plan. Render's public pricing page listed `2c-4g` at USD $85/month when checked 2026-12-12; billing/workspace charges and actual Dashboard availability must be confirmed before any decision. This is a test-sizing placeholder, not a measured or approved production size.

Render services communicate on a private network when they are in the same workspace and region. Free web services can initiate private requests to paid services in the same region, but cannot receive private network requests. Free web services can spin down after 15 minutes without inbound traffic and take about a minute to wake. Therefore, the current Free staging API is capable of initiating a private request if region/workspace conditions match, but it is unsuitable for a reliable attendance response time. The production Free API has the same cold-start concern. These platform facts were checked against Render's [private network documentation](https://render.com/docs/private-network), [Free service limitations](https://render.com/docs/free), and [public compute pricing](https://render.com/pricing) on 2026-12-12.

Render Private Services have no public `onrender.com` URL and are intended for same-network service access. Obtain the service address from Dashboard → service → Connect → Internal after creation; do not derive or guess it. See Render's [Private Services documentation](https://render.com/docs/private-services).

## Certificate identity and trust design

Each direction has a separate private CA for each environment:

```text
STAGING
Express staging -- trusts staging inference-server CA --> private inference staging
Express staging -- presents leaf signed by staging backend-client CA --> inference staging trusts that CA
    backend TLS client URI SAN: spiffe://ait-ncc/backend/staging

PRODUCTION (separate roots, leafs, fingerprints and secrets)
Express production -- trusts production inference-server CA --> private inference production
Express production -- presents leaf signed by production backend-client CA --> inference production trusts that CA
    backend TLS client URI SAN: spiffe://ait-ncc/backend/production
```

The inference service validates the actual TLS peer certificate before HTTP routing: its trusted chain/expiry are checked by OpenSSL, then `face-service/app/private_server.py`'s Uvicorn protocol requires the environment's exact URI SAN and an allowed SHA-256 leaf fingerprint. `X-Forwarded-Client-Cert`, `X-Client-Certificate-Identity`, and other request headers are not used as proof of TLS identity. `X-Service-Client-Id` and `X-Service-Secret` remain additional application checks. The backend validates the inference server chain and exact hostname/SAN using Node's standard HTTPS verification and sends its client certificate.

Staging identities and fingerprints must never be accepted in production. The private client CA should issue only to that environment's authorized backend. Emergency retirement removes the affected leaf fingerprint from the active allowlist and restarts the service. The service accepts a current and next client leaf only during an explicit overlap of at most 48 hours; after the deadline, only the next fingerprint works. Rotation values are process-start configuration and require a restart. There is no CRL/OCSP client-certificate check; exact leaf fingerprint allowlisting supplies immediate application-level revocation after restart.

### Certificate and key checks

Before loading Secret Files, an authorized certificate operator must verify offline:

1. The server leaf is signed by the correct environment's inference-server CA; EKU includes `serverAuth`; its DNS SAN is the exact Render Internal hostname; dates and key usage are valid.
2. The backend client leaf is signed by the correct environment's backend-client CA; EKU includes `clientAuth`; its URI SAN is the fixed environment identity above.
3. Leaf certificate fingerprints match `FACE_SERVICE_CLIENT_CERT_SHA256` (and, only during approved rotation, `FACE_SERVICE_CLIENT_CERT_NEXT_SHA256`). Use SHA-256 of the DER certificate, represented as 64 lowercase hex digits without colons.
4. Each certificate matches its private key. For example, compare the public-key hashes from `openssl x509 -in leaf.crt -pubkey -noout` and `openssl pkey -in leaf.key -pubout`; never print or log the private key.
5. The server SAN is generated only after the actual Render internal hostname is assigned. The backend request will reject a hostname/SAN mismatch.
6. Staging and production each have different server CA, client CA, server leaf/key, client leaf/key, fingerprints, shared service secret, and client/service identity settings.

The TLS startup validates certificate/key consistency through Uvicorn's TLS context load. The automated test also rejects mismatched client cert/key and server cert/key pairs. Secret File permissions and readability by runtime UID 10001 must be checked on Render before rollout; local tests cannot establish Render's mount ownership semantics.

## npm audit findings

Captured from the backend worktree on 2026-12-12. `npm audit` exited 1, as expected for findings. The complete audit reports **five vulnerable package entries** (1 critical, 1 high, 3 moderate). `npm audit --omit=dev` reports **four** (1 critical, 1 high, 2 moderate); the fifth finding is development-only `ts-node-dev`. The earlier `npm install` summary of five therefore matches the full-tree count, not the production-only count.

| Package | Installed version(s) and path | Severity / affected range | Audit remediation and compatibility assessment |
|---|---|---|---|
| `tar` | `6.2.1` from `@tensorflow/tfjs-node@4.22.0`; `7.5.24` from the existing `@mapbox/node-pre-gyp@2.0.3` override nested under `@tensorflow/tfjs-node` | Critical aggregate; numerous advisories cover vulnerable tar 6/7 releases. The audit includes critical `GHSA-23hp-3jrh-7fpw` (range `<=7.5.18`) and newer tar advisories affecting `<8.0.2`/`<=8.0.1`. | Current npm registry reported `tar@8.1.7`; the audited minimum for the newer range is 8.0.2. TensorFlow declares `tar:^6.2.1`, while node-pre-gyp declares `tar:^7.4.0`. Forcing 8.x violates both declared ranges and may break extraction/install semantics. No override applied. |
| `@tensorflow/tfjs-node` | Direct production dependency `4.22.0` | High aggregate through `rimraf` and `tar`; audit range `>=0.1.12`. | `npm audit` suggests `0.1.11`, marked a SemVer-major change, which is not a compatible update for the installed 4.22.0 runtime. Registry reported latest `4.22.0`; no compatible patched release was established. |
| `rimraf` | `2.7.1`, pulled by `@tensorflow/tfjs-node`; also in the development `ts-node-dev` path | Moderate; affected range `2.3.0–3.0.2` or `4.2.0–6.1.3`. | Registry reported latest `6.1.4`; `npm audit --omit=dev` says a fix is available, but TensorFlow requests `^2.6.2`. A major override would need API/install-script compatibility testing. Full audit says no complete compatible fix because parent constraints remain. |
| `glob` | `7.2.3`, through `rimraf@2.7.1` | Moderate, `GHSA-c6wh-w8c3-cv3g`, affected `<=14.0.5`. | Registry reported latest `15.0.3`; audit omit-dev indicates a fix is available, but current rimraf 2 dependency requests glob 7. A major override is not established safe. Full-tree audit reports no complete fix. |
| `ts-node-dev` | Direct development dependency `2.0.0` (`dev` path through `rimraf`) | Moderate via vulnerable `rimraf`; not included in `npm audit --omit=dev`. | Full audit reports `fixAvailable:false`. This package is development tooling, not imported by production `start`; no unrelated development dependency change was made. |

`npm view` confirmed `@tensorflow/tfjs-node@4.22.0` declares `tar:^6.2.1`, `rimraf:^2.6.2`, and `@mapbox/node-pre-gyp:^1.0.9`; the dirty lock currently resolves the overridden node-pre-gyp to 2.0.3. `npm explain` confirmed the paths above. The audit advisories do not establish exploitability through attendance requests, but the archive parser is in the TensorFlow native package installation chain, so treat install-time exposure as a release risk. Do not claim these findings are fixed; resolve them in a dedicated dependency change with native install/runtime and FaceAPI/SFace regressions.

No dependency upgrade, override, or automatic audit fix was applied in this phase.

The `tar` package entry aggregates multiple GitHub advisories: `GHSA-34x7-hfp2-rc4v`, `GHSA-8qq5-rm4j-mr97`, `GHSA-83g3-92jg-28cx`, `GHSA-qffp-2rhf-9h96`, `GHSA-9ppj-qmqm-q256`, `GHSA-r6q2-hw4h-h46w`, `GHSA-vmf3-w455-68vh`, `GHSA-w8wr-v893-vjvp`, `GHSA-23hp-3jrh-7fpw` (critical), `GHSA-8x88-c5mf-7j5w`, `GHSA-gvwx-54wh-qm9j`, `GHSA-r292-9mhp-454m`, `GHSA-25mm-r35j-6hgm`, `GHSA-mhqm-9wj8-w7r4`, `GHSA-jmj2-9c5q-vw73`, `GHSA-hqgx-p3r3-2cfg`, `GHSA-gvrf-jx37-rjv5`, `GHSA-6wwr-g865-f46r`, `GHSA-4pf9-5fpx-xmr6`, `GHSA-3wwj-8j6r-q339`, `GHSA-98v3-7xjr-fg83`, `GHSA-wpwg-r92p-fjjh`, `GHSA-rgjp-p5j7-w36x`, `GHSA-qv2w-fc3h-pm27`, `GHSA-p96f-8xj2-g85p`, `GHSA-mpg7-vg3p-wc3m`, `GHSA-ffhw-4r4q-5cwv`, `GHSA-7c32-79xj-j3jp`, `GHSA-72fp-85cc-g945`, `GHSA-xm6h-2993-3ch9`, `GHSA-9hmx-4f52-v64x`, `GHSA-9239-v992-p74f`, `GHSA-5qxq-cgm8-6j7r`, and `GHSA-343g-5v7x-x325`. `rimraf` and `@tensorflow/tfjs-node` are npm audit aggregate entries whose `via` paths point to these vulnerable dependencies; the direct `glob` advisory is `GHSA-c6wh-w8c3-cv3g`.

## Staging-only preflight checklist

### Service and capacity

- [ ] Confirm the existing `ait-ncc-backend-staging` is in Singapore and note its Free plan/cold-start behavior. A Free web service may send private requests outbound to paid services in-region; it cannot receive private inbound traffic.
- [ ] Obtain approval before creating a separate paid inference Private Service (`pserv`) in Singapore and in the same workspace/network environment. Do not use a public Web Service.
- [ ] Start with the template's `2c-4g` only as a provisional smoke-test resource; verify plan availability and estimate memory/CPU from model load and p50/p95 inference measurements before operational sizing. No latency target is established by this preflight.
- [ ] Keep the existing staging API plan unchanged for this task. If testing cold-start impact on the backend, request separate authorization to use an always-on paid staging API. Production plan remains untouched.
- [ ] Confirm the template's Docker root (`face-service`) and Dockerfile (`Dockerfile.private`), image command (`python -m app.private_server`), bind `0.0.0.0:8000`, no database variables, no public ingress, no model files in the image, and all biometric clearance values false.
- [ ] Use a read-only model mount only after separate artifact clearance. Model directories/checksums are not made available or loaded by the health-only preflight.

### Address, certificates and secrets

- [ ] After service creation, copy the exact Internal hostname and assigned port from Render Connect → Internal. Do not substitute a public `.onrender.com` hostname or guess a suffix.
- [ ] Issue the server leaf with `DNS:<exact-internal-hostname>` SAN and `serverAuth`, then verify its chain, expiry, key match, fingerprint, and backend trust.
- [ ] Issue a separate backend client leaf with the staging URI SAN and `clientAuth`; verify its chain/key and configure its current SHA-256 fingerprint. Set staging `FACE_SERVICE_DEPLOYMENT_ENV=staging`.
- [ ] Upload backend Secret Files: `/etc/secrets/face-service-server-ca.crt`, `/etc/secrets/backend-client.crt`, `/etc/secrets/backend-client.key` mapped to `FACE_SERVICE_SERVER_CA_FILE`, `FACE_SERVICE_CLIENT_CERT_FILE`, `FACE_SERVICE_CLIENT_KEY_FILE`.
- [ ] Upload inference Secret Files: `/etc/secrets/inference-server.crt`, `/etc/secrets/inference-server.key`, `/etc/secrets/backend-client-ca.crt` mapped to `FACE_SERVICE_TLS_CERT_FILE`, `FACE_SERVICE_TLS_KEY_FILE`, `FACE_SERVICE_CLIENT_CA_FILE`.
- [ ] Confirm UID 10001 can read inference keys and restrictive permissions pass startup checks. Confirm backend runtime can read its key with no group/world permission bits. Never put CA signing keys or leaf private keys in Git, image layers, ordinary environment values, logs, or frontend config.
- [ ] Configure `FACE_SERVICE_URL=https://<exact-host>:<port>`, exact one-host `FACE_SERVICE_PRIVATE_HOSTS`, matching `FACE_SERVICE_PRIVATE_PORT`, distinct API/client service IDs, inference `FACE_SERVICE_ID`/`FACE_SERVICE_EXPECTED_CLIENT_ID`, matching high-entropy `FACE_SERVICE_SECRET`, and leaf fingerprint. Use only staging credentials. Do not enable processing gates.
- [ ] Confirm private service no-public-ingress status and same-workspace/same-region path. Private service receives private requests; static Netlify frontend does not participate in this network path.

## Exact non-biometric staging verification sequence

Run only after the owner separately authorizes service provisioning and staging Secret File configuration. This is a procedure, not evidence that deployment occurred. Keep all gates false and use only authenticated `GET /internal/health`.

1. **Check DNS from the backend staging runtime** with the operating-system resolver against the exact Internal hostname. Confirm it returns private network addresses. Do not print environment values or secrets. Failure: stop; inspect same workspace/region and Render Connect address.
2. **Check TCP** from that backend runtime to the assigned private port with a bounded connect timeout. Do not fall back to public DNS, public URL, or another host.
3. **Check TLS server trust and validity** using the configured inference-server CA and backend client leaf/key. Verify TLS 1.2+, server certificate chain, validity dates and key match.
4. **Check hostname/SAN** by making the HTTPS request to the exact Internal hostname (not an IP). Node's default SAN verification must succeed. As a negative control in a nonproduction test environment, a wrong hostname or CA must fail.
5. **Check mTLS client authentication**: valid staging client certificate succeeds; absent, untrusted, expired, wrong-SAN, wrong-fingerprint, or retired cert fails before the app route. Do not spoof `X-Forwarded-*` to simulate identity.
6. **Check identity and rotation**: matching staging SPIFFE URI SAN + active fingerprint succeeds; production SAN, unlisted fingerprint, and retired fingerprint fail. During a reviewed rotation, both exact leaf fingerprints work only until the configured deadline (maximum 48 hours); after deadline old fails and next succeeds.
7. **Check app authentication**: correct `X-Service-Client-Id` and secret succeed; independently test wrong client ID and wrong secret receive denial. Verify expected inference `X-Face-Service-Id` and response `service_id` match the configured staging service ID.
8. **Check contract**: response JSON is exactly `{ "status": "available", "contract_version": "sface-atomic-v1", "service_id": "<configured-staging-id>" }` and status 200. No model fields or roster data should be returned.
9. **Check failure behavior**: test an unavailable port and bounded timeout from a local test first; in staging, a deliberately unavailable service must fail closed without an attendance write. No retry may turn the failure into success.
10. **Confirm no model/PAD load**: health handler is intentionally non-biometric; check startup/service telemetry and a model-free image. Do not call `/internal/ready`, `/identify-roster`, enrollment, PAD, or attendance routes. Keep `BIOMETRICS_ENABLED`, model/PAD clearance, inference gate, and 1:N policy false.
11. **Confirm no public ingress** in Dashboard and attempt no public-hosted request. Private Service has no public URL; only same-network clients should resolve/connect.
12. Record timestamps, nonsecret service identifiers, DNS/TCP outcome, TLS version, certificate fingerprints, health response code/version, and measured health latency. Never record keys, secrets, frames, templates, or cadet identities.

Local test commands (run from backend worktree; they use temporary synthetic certificates and local loopback only):

```sh
cd backend
npm run test:biometric-private-runtime
npm run test:biometric-private-mtls
cd ../face-service
.venv/bin/python -m unittest tests.test_private_hosted_contract tests.test_safety_contract
```

These tests do not establish Render DNS, ingress, certificates, Secret File permissions, or hosted connectivity.

## Release and approval prerequisites

- Institutional 1:N policy and privacy/data-retention decisions remain approved and published prerequisites; they are not changed here.
- Model/checkpoint and training-data rights plus PAD evaluation/clearance remain pending. No actual model is loaded by this preflight.
- Security review must approve certificate custody, per-environment identity issuance, 48-hour rotation maximum, emergency fingerprint retirement, Render Secret File permissions, and private service access.
- Project owner must separately authorize staging resource creation/plan selection, credentials, and the non-biometric health-only check.
- Actual inference, camera testing, volunteer participation, and attendance persistence require later approvals and a distinct test plan.
