# FaceAPI / TensorFlow Dependency Security Review

**Review date:** 2026-12-12
**Scope:** backend dependency tree and current local backend source; no Render service or hosted configuration was changed.
**Current decision (Phase 4.7):** the legacy FaceAPI/TensorFlow code remains isolated under `backend/legacy-faceapi-runtime/`; the primary backend production Docker image contains neither package. The four primary Prisma-chain audit entries have been remediated in the lockfile using the existing narrowly scoped overrides for `prisma > @prisma/config`. Both full and production-only audits now report zero vulnerabilities. The historical Phase 4.6 assessment below records its then-current findings and is superseded by the Phase 4.7 results at the end of this document.

## Executive finding

The active automatic SFace 1:N route delegates recognition and PAD to the Python face service. It does not call FaceAPI or TensorFlow inference. The old backend FaceAPI inference adapter remains reachable from a local-only readiness check, and FaceAPI provider metadata/persistence helpers remain in the backend source and tests. The old frontend FaceAPI components are still mounted by `RoleShellView`, but submit to backend endpoints that now fail closed. Therefore FaceAPI is not an operational attendance provider in the current backend, but its legacy code path and compatibility surface have not been removed.

Removing `@tensorflow/tfjs-node` now would break the gated local FaceAPI readiness/inference adapter and would require coordinated source/test/template compatibility decisions. Keeping it in the main package also means its install scripts execute during the Docker builder's `npm ci`, and pruning production dependencies occurs only after the build. The prudent destination is **Option B: isolate the legacy FaceAPI runtime from the primary SFace backend**, with an explicit compatibility plan. Until that work is reviewed and tested, retain the existing chain and treat the audit exposure as an unresolved release risk. No advisory was suppressed and no override was added in this review.

## Usage and call graph

### Primary SFace 1:N attendance

```text
Express startup (`backend/src/server.ts`)
  └─ mounts attendance routes at /api/attendance
       └─ POST /sessions/:sessionId/identify-and-mark
            └─ biometricRosterIdentification.controller.identifyAndMarkAttendance
                 ├─ server-derived session/operator/eligible roster and lease checks
                 ├─ biometricSFaceRosterTemplates.loadSFaceRosterTemplates
                 ├─ localFaceService.client.identifySFaceRosterFrames
                 │    └─ atomic authenticated Python service request (YuNet/SFace/MiniFASNet)
                 └─ attendance.controller.recordVerifiedBiometricAttendance
                      └─ canonical markAttendance transaction
```

This code path uses the SFace service contract and SFace provider metadata. It does not invoke `describeFaceApiFrame`, `matchFaceApiDescriptor`, or `@tensorflow/tfjs-node` inference. The service client imports the FaceAPI `FaceApiFaceBox` type and readiness function, but the SFace route itself uses the SFace request path.

### Legacy FaceAPI backend reachability

```text
GET /api/biometric/policy?purpose=ATTENDANCE_1_TO_1
  └─ biometricConsent.controller.getBiometricPolicyNotice
       └─ localFaceService.client.isLocalFaceServiceReady
            └─ isLocalBiometricVolunteerEnabled (must pass first)
                 └─ faceApiRecognition.service.isFaceApiRuntimeReady
                      └─ nativeAdapter / createNativeFaceApiAdapter
                           ├─ requires BIOMETRICS_ENABLED=true
                           ├─ requires FACE_API_MODEL_ARTIFACTS_CLEARED=true
                           ├─ verifies pinned model asset hashes
                           ├─ dynamically requires @tensorflow/tfjs-node
                           └─ loads TinyFaceDetector, 68-point tiny landmarks,
                              and FaceRecognition nets from disk
```

`isLocalBiometricVolunteerRuntime` requires `NODE_ENV=development`, explicit local volunteer and biometric flags, no hosted-runtime marker, and both Prisma URLs targeting the same loopback database. Consequently, the FaceAPI readiness branch short-circuits in Render production. The module is imported through the readiness client, but TensorFlow and the FaceAPI Node build are dynamically required only after runtime/model-clearance gates pass. No model was loaded or inference executed for this review.

`faceApiRecognition.service.ts` also exports `describeFaceApiFrame` and `matchFaceApiDescriptor`. Repository search found no production caller of either function. `biometricFaceApiRosterTemplates.service.ts` likewise has no production call site in this source tree. `biometricEnrollmentPersistence.service.ts` is used by SFace enrollment and imports FaceAPI metadata to retain a compatibility persistence helper; its active enrollment caller invokes the SFace variant, not the FaceAPI variant.

### Legacy UI and backend contracts

- `frontend/src/components/attendance/FaceAttendanceModal.tsx` and `FaceEnrollmentModal.tsx` import browser FaceAPI and are lazily mounted in `frontend/src/components/shells/RoleShellView.tsx`.
- The attendance modal posts a browser descriptor to `/api/attendance/sessions/:id/verify-face`; `attendance.controller.verifyFaceAttendance` always returns the fail-closed unavailable response.
- The enrollment modal posts a browser descriptor and client consent fields to `/api/attendance/biometrics/enroll`; `enrollBiometricTemplate` always returns `503 BIOMETRIC_ENROLLMENT_DISABLED`.
- The historical `/scan` controller also fails closed. These UI calls do not establish a functioning backend FaceAPI identity pipeline and must not be re-enabled by removing the guards.
- The new server-side self-enrollment endpoint and current SFace attendance route use the Python SFace service, not the FaceAPI runtime.

### Tests and other features

Backend tests referencing FaceAPI code/metadata include `face-api-recognition.test.ts`, `biometric-enrollment-readiness-postgres.integration.test.ts`, `biometric-postgres-persistence.integration.test.ts`, and `biometric-sface-provider.test.ts`. They cover compatibility, metadata or blocked readiness contracts; they do not establish cleared real-model inference. No non-attendance production feature importing TensorFlow or FaceAPI was found.

The frontend has its own `@vladmandic/face-api` dependency and historical model-loading code. It is outside the backend npm audit tree and is not removed by this review.

## Dependency tree and advisories

Observed backend lock/runtime package versions:

```text
backend (production dependency)
└─ @tensorflow/tfjs-node@4.22.0
   ├─ tar@6.2.1
   ├─ rimraf@2.7.1
   │  └─ glob@7.2.3
   └─ @mapbox/node-pre-gyp@2.0.3 (existing scoped override; declared by tfjs-node as 1.0.9)
      └─ tar@7.5.24
```

The TensorFlow installer uses `rimraf` and `node-pre-gyp`; its resource downloader uses `tar.x(...).pipe(...)`. These packages are chiefly exposed during install/resource extraction, rather than on each attendance request, but the Docker builder runs `npm ci` with install scripts before `npm prune --production`. The vulnerable code therefore remains a build/install supply-chain concern even if the resulting runtime image later prunes a package.

| Package/finding | Installed version(s) | Audit range / available fixed line | Path and impact | Decision |
|---|---|---|---|---|
| `tar` — critical aggregate of multiple GHSA advisories | `6.2.1`, `7.5.24` | Audit reports `<=8.0.1`; fixed line starts at `8.0.2` (`8.1.7` was registry latest when checked) | TensorFlow install/resource extraction; both copies are in the production dependency tree. | No override: tar 8 changes/removes the stream API used by TensorFlow's `.pipe(tar.x(...))`; node-pre-gyp's declared range is `^7.4.0`. |
| `@tensorflow/tfjs-node` — high aggregate finding | `4.22.0` | Registry latest observed `4.22.0`; npm audit proposes `0.1.11` as a breaking major downgrade | Direct production dependency; native backend used by gated FaceAPI adapter and required to initialize that adapter. | No compatible patched release established. Do not accept npm's old major suggestion. |
| `rimraf` — moderate | `2.7.1` | Audit marks `2.3.0–3.0.2` and `4.2.0–6.1.3` affected; latest patched line observed is `6.1.4` | `tfjs-node → rimraf`; install cleanup. | New API changes risk the TensorFlow installer, which wraps rimraf in `util.promisify`; a promise-only implementation may not invoke the callback expected by that wrapper. |
| `glob` — moderate | `7.2.3` | Advisory affects `<=14.0.5`; `14.0.6` is fixed | `tfjs-node → rimraf@2 → glob`; glob 7 API is consumed by old rimraf. | Do not force glob 14 under rimraf 2; this crosses the major API boundary. Updating rimraf alone does not solve TensorFlow install compatibility. |

The `tar` package entry aggregates these advisories in the current npm audit data (both installed tar nodes are included): `GHSA-34x7-hfp2-rc4v`, `GHSA-8qq5-rm4j-mr97`, `GHSA-83g3-92jg-28cx`, `GHSA-qffp-2rhf-9h96`, `GHSA-9ppj-qmqm-q256`, `GHSA-r6q2-hw4h-h46w`, `GHSA-vmf3-w455-68vh`, `GHSA-w8wr-v893-vjvp`, `GHSA-23hp-3jrh-7fpw`, `GHSA-8x88-c5mf-7j5w`, `GHSA-gvwx-54wh-qm9j`, `GHSA-r292-9mhp-454m`, `GHSA-25mm-r35j-6hgm`, `GHSA-mhqm-9wj8-w7r4`, `GHSA-jmj2-9c5q-vw73`, `GHSA-hqgx-p3r3-2cfg`, `GHSA-gvrf-jx37-rjv5`, `GHSA-6wwr-g865-f46r`, `GHSA-4pf9-5fpx-xmr6`, `GHSA-3wwj-8j6r-q339`, `GHSA-98v3-7xjr-fg83`, `GHSA-wpwg-r92p-fjjh`, `GHSA-rgjp-p5j7-w36x`, `GHSA-qv2w-fc3h-pm27`, `GHSA-p96f-8xj2-g85p`, `GHSA-mpg7-vg3p-wc3m`, `GHSA-ffhw-4r4q-5cwv`, `GHSA-7c32-79xj-j3jp`, `GHSA-72fp-85cc-g945`, `GHSA-xm6h-2993-3ch9`, `GHSA-9hmx-4f52-v64x`, `GHSA-9239-v992-p74f`, `GHSA-5qxq-cgm8-6j7r`, and `GHSA-343g-5v7x-x325`. npm reports these through the tar finding, not as 34 separate package entries.

`ts-node-dev@2.0.0` was a separate development-only advisory path through `rimraf`. It has been removed from `backend/package.json` and `package-lock.json`; the `dev` script uses Node's built-in `--watch` with `ts-node/register`. A stale local `node_modules` copy may show as extraneous but is not in the locked dependency graph. No newer ts-node-dev release was available when checked.

The current `npm audit` and `npm audit --omit=dev` both report 4 package findings: critical 1, high 1, moderate 2. The full audit still finds no independent Prisma advisory in the current tree.

## Three options

### A. Remove FaceAPI from this repository/backend

**Security:** removes the backend TensorFlow install chain if all references, tests and metadata helpers are removed.
**Compatibility:** breaks the local-only FaceAPI readiness/inference adapter and any legacy FaceAPI-encrypted enrollment compatibility. The frontend still contains FaceAPI UI and would need an intentional product decision because its backend endpoints already fail closed.
**Maintenance:** simplest only after a confirmed retirement decision, template inventory/retention decision and frontend cleanup.
**Assessment:** not safe as an unannounced patch in this task; no destructive template migration/deletion is justified.

### B. Isolate the legacy FaceAPI runtime

**Security:** best long-term reduction for the primary backend: make the SFace backend install/build free of TensorFlow's native installer chain; retain FaceAPI only in a separate local-only legacy package/runtime.
**Compatibility:** preserve old code and tests behind an explicit boundary; require an explicit decision on legacy FaceAPI enrollment/template support and ensure the primary backend cannot invoke it.
**Maintenance:** adds a separate manifest/lockfile, build/test path, and version lifecycle. The separate runtime must not be exposed as a hosted inference service or bypass current gates.
**Install-script condition:** isolation reduces the main backend's exposure only if its Docker build context and `npm ci` no longer install the TFJS chain. Moving it to a dev dependency alone is insufficient because the current Docker builder installs all dependencies before pruning.

### C. Retain and document compensating controls

**Security:** leaves the critical install-time exposure in the main backend build and runtime dependency graph.
**Compatibility:** no application behavior changes.
**Maintenance:** least immediate work, but requires risk acceptance, monitored upstream updates, lockfile review and controlled build inputs.
**Assessment:** acceptable only as a temporary, explicit release risk; not recommended for staging release while critical/high findings remain.

## Recommendation and action taken

Recommend **Option B as the next reviewed implementation**, but do not perform the extraction as an incidental audit fix. The current frontend still exposes legacy FaceAPI UI and the backend retains legacy metadata/readiness helpers; moving only packages would silently change local behavior. A safe isolation change must jointly define which legacy UI and encrypted templates remain supported, relocate the server-only runtime and its tests, and ensure that the main Docker build does not install those packages.

For this review, no runtime source, dependency version, override, biometric gate, or hosted configuration was changed. The previously made development-only `ts-node-dev` removal is retained. Until Option B is implemented and verified, require explicit security-risk acceptance before staging backend image creation because vulnerable install scripts execute in the builder.

## Node runtime compatibility

- `backend/package.json` has no `engines` declaration; no repository `.nvmrc` or `.node-version` was found.
- `render.yaml` declares a Docker runtime and points at `backend/Dockerfile`.
- `backend/Dockerfile` uses `node:22-alpine` for both builder and runner. Thus the configured container Node major is 22 (the image tag is not digest-pinned).
- The current local shell reports Node `v25.9.0`.
- The updated development watcher requires Node `>=18.11` (`node --watch`) and is compatible with the Docker Node 22 major. This review did not change the image tag or Render configuration.

## Verification

Commands are run from `backend/`; `DATABASE_URL` and `DIRECT_URL` are unset for test/build commands.

| Command | Result |
|---|---|
| `npm audit` | Exit 1; 4 package findings: 1 critical, 1 high, 2 moderate. |
| `npm audit --omit=dev` | Exit 1; same 4 findings, confirming they are in the production dependency tree. |
| `env -u DATABASE_URL -u DIRECT_URL npm test` | Exit 0. All scripted tests passed; full-schema PostgreSQL persistence was explicitly skipped because biometric gates remain closed. |
| `env -u DATABASE_URL -u DIRECT_URL npm run test:attendance-station` | Exit 0. Mocked/security attendance regressions passed. |
| `env -u DATABASE_URL -u DIRECT_URL npm run test:biometric-private-mtls` | Exit 0. Local HTTPS/mTLS health and negative cases passed; no biometric model/route was called. |
| `env -u DATABASE_URL -u DIRECT_URL npm run build` | Exit 0. Prisma Client generation and TypeScript build passed. |
| `git diff --check` | Exit 0. |

Biometric tests use synthetic or mocked results and maintain the closed runtime/policy gates. No real SFace, YuNet, MiniFASNet or FaceAPI model was loaded; no physical camera or cadet data was used.

## Release recommendation

**Do not stage/deploy the backend image until the critical/high dependency exposure is either removed through the reviewed isolation design or formally risk-accepted.** FaceAPI is not required for the primary SFace 1:N attendance request path, but a source-backed legacy local readiness/adapter surface still exists. All biometric/provider/model/PAD/1:N policy gates remain closed.

---

## Phase 4.6 — isolation implemented (2026-12-12)

This section supersedes the earlier recommendation to leave TensorFlow in the primary backend. The extraction is now present in the dirty local worktree; no commit, push, deployment, gate change, model inference, or database migration was performed.

### Resulting boundary

```text
Primary NCC backend image
  Express + Prisma + SFace metadata/persistence
  ├─ /identify-and-mark → server-scoped SFace roster → atomic Python SFace/PAD request
  ├─ canonical attendance writer
  └─ no FaceAPI/TensorFlow package, loader, route, or inference import

Separate backend/legacy-faceapi-runtime package
  ├─ pinned @vladmandic/face-api 1.7.15 and @tensorflow/tfjs-node 4.22.0
  ├─ historical inference adapter and synthetic contract tests
  ├─ explicit development + loopback + dual-flag + non-hosted guard
  ├─ health-only local HTTP process; no enrollment/recognition HTTP route
  └─ model assets are not copied into its image; provenance/rights remain pending
```

Primary source retains only `legacyFaceApiMetadata.service.ts` and the old provider-specific persistence/roster compatibility helpers. These classify historical encrypted records and tests; they do not load TFJS, infer faces, enter the SFace gallery, or influence the SFace matcher. `biometricSFaceRosterTemplates.service.ts` still requires the exact SFace provider, model/version, descriptor format, current subject-authored 1:N consent, and decryptable ciphertext. No record is converted, rewritten, or deleted.

`localFaceService.client.ts` now makes the primary backend's historical FaceAPI readiness answer fail closed without probing a service. The isolated FaceAPI adapter also requires the explicit local-only legacy runtime policy; production/hosted markers, production `NODE_ENV`, a non-loopback bind, or any missing flag deny initialization. The separate server exposes `/health` only, reports `model_loaded:false` and `inference_available:false`, and returns 404 for inference paths. It is not configured or connected to ordinary NCC attendance operations.

### Legacy dependency risk remains visible

The primary backend `package.json` and `package-lock.json` no longer contain `@tensorflow/tfjs-node` or `@vladmandic/face-api`. A lockfile package-node scan found no TFJS/FaceAPI entries. After regenerating the lockfile with npm 10.9.9 to match the Node 22 Docker builder, both primary `npm audit` and `npm audit --omit=dev` report **4 high Prisma-chain findings** (`prisma`, `@prisma/config`, `deepmerge-ts`, and `effect`). The earlier npm 11 lock view reported zero but was not installable by the production builder; it is superseded by the compatible lock and current audit result.

The new legacy runtime has an independent manifest and lockfile, pinning FaceAPI 1.7.15 and TFJS Node 4.22.0. Its `npm audit` reported **6 vulnerable package entries: 1 critical, 3 high, 2 moderate**: `tar`, `@tensorflow/tfjs-node`, `@mapbox/node-pre-gyp`, `adm-zip`, `rimraf`, and `glob`. These findings are intentionally not suppressed or overridden. This runtime must not be built, enabled, or deployed until the legacy feature is separately reviewed and the dependencies are remediated or formally accepted. The inference adapter is retained for compatibility analysis, not activated by the health-only server.

### Frontend behavior and stored-template compatibility

- Cadet self-enrollment remains in the authenticated profile's 1:N consent panel and is explicitly gated on published consent and provider clearance.
- The staff-assisted five-frame component is labelled **SFace 1:N** and states that the server creates SFace templates; browser-generated FaceAPI vectors are not accepted as SFace.
- The active scanner continues to call only the current `identify-and-mark` route. The session attendance modal is the separate manual roster, not a FaceAPI recognition route.
- The primary backend preserves old provider/model/descriptor identifiers for historical record handling. SFace roster construction filters to SFace-specific metadata and cannot reinterpret a FaceAPI 128-vector.
- No destructive migration or historical enrollment mutation was made. Eventual legacy retention/deletion remains an institutional data-governance decision.

### Verification status

| Check | Result |
|---|---|
| `npm audit` in primary backend | Exit 1, 4 high Prisma-chain advisories; no TFJS/FaceAPI packages in the lock |
| `npm audit --omit=dev` in primary backend | Exit 1, same 4 high Prisma-chain advisories |
| `npm audit` in `legacy-faceapi-runtime` | Exit 1, 6 visible advisories (1 critical, 3 high, 2 moderate) |
| Legacy package TypeScript build | Passed (`npm run build`) |
| Legacy synthetic descriptor/runtime tests | 4 checks passed (descriptor/JPEG contract plus 3 runtime tests); no inference/model loading |
| Legacy Docker image | Not built: its install would execute the still-vulnerable TensorFlow native installation chain; the image remains disabled and must not be deployed |
| Frontend complete Node test suite | 57 passed (`node --test tests/*.test.mjs`; the package has no `npm test` script) |
| Frontend production build | Passed |
| Python face-service unit suite | 52 passed, 1 skipped (`.venv/bin/python -m unittest discover -s tests`) |
| Python `compileall` | Passed (`.venv/bin/python -m compileall -q app tests scripts`) |
| Backend `npm test` and `npm run test:attendance-station` | Both exit 0 with database URLs unset; attendance suite includes SFace metadata/provider binding, spoof veto, readiness and manual-fallback regressions |
| `npm run test:biometric-private-mtls` | Passed; local HTTPS/mTLS health and negative cases; no biometric route/model called |
| Backend `npm run build` | Passed; Prisma Client generated and TypeScript compiled |
| Disposable PostgreSQL route test | Passed 20 route scenarios on PostgreSQL 18.4, database `ncc_biometric_test_phase46_route3_20261212`, with synthetic records and mocked inference; first checked the ordinary route returning 503 with gates closed. Synthetic rows were removed and the database was dropped (verification count 0). |
| Primary Docker build | Passed with Node 22/npm 10 after lockfile regeneration. `npm ci`/prune still reports 4 high Prisma-chain advisories; Docker image inspection confirms TFJS and FaceAPI are absent. |
| Model inference / physical camera | Not run |

The frontend worktree has no `npm test` script. Its complete Node test suite is `node --test tests/*.test.mjs`; it passed 57 tests. The production frontend build also passed.

### Current audit detail

| Tree | Installed package path | Audit result |
|---|---|---|
| Primary backend | `prisma@6.19.3` → `@prisma/config@6.19.3` → `deepmerge-ts@7.1.5` and `effect@3.21.0` | 4 high package findings in both full and `--omit=dev` audit. `deepmerge-ts` advisory `GHSA-ggr8-5vv4-36mx`; `effect` advisory `GHSA-7589-6fvf-x4pw`; Prisma and config aggregate these paths. npm offers `prisma@7.10.1` as a SemVer-major remediation. Not changed here. |
| Isolated legacy runtime | `@tensorflow/tfjs-node@4.22.0` → `@mapbox/node-pre-gyp@1.0.9`, `tar@6.2.1`, `rimraf@2.7.1` / `3.0.2`, `glob@7.2.3`, `adm-zip@0.5.18`; plus `@vladmandic/face-api@1.7.15` | 6 package findings: critical `tar`, high TFJS Node / node-pre-gyp / adm-zip, moderate rimraf / glob. These remain visible and are not fixed by isolation. |

The local Docker build is a build-compatibility check only. The resulting primary image resolves neither `@tensorflow/tfjs-node` nor `@vladmandic/face-api`; the image build reports the four Prisma advisories. The production lock has no TFJS/FaceAPI packages.

### Remaining risks

1. The isolated legacy dependency tree remains vulnerable (1 critical, 3 high, 2 moderate), as shown above; do not build or deploy it as an operational inference service. The primary tree separately retains 4 high Prisma-chain findings that require a focused follow-up review.
2. FaceAPI checkpoint/training-data provenance and intended-use rights remain pending; no model artifact was copied into the new runtime.
3. The regenerated primary lockfile is accepted by npm 10.9.9 in the local Node 22 Docker build. The primary audit still reports 4 high Prisma-chain findings; review that dependency update separately before release.
4. Real YuNet/SFace/MiniFASNet inference, physical-camera attendance, and live latency are not verified. All model/PAD/provider/1:N policy gates remain closed.

## Phase 4.7 — Prisma transitive advisory remediation (2026-12-12)

The two underlying advisories were reported as four vulnerable package nodes. The original locked path was `prisma@6.19.3` → `@prisma/config@6.19.3` → `deepmerge-ts@7.1.5` and `effect@3.21.0`. `@prisma/config` and `prisma` were npm's affected parent/aggregate entries; they were not two additional independent GHSA advisories.

| Advisory | Affected child | Affected range | First patched release | Result |
|---|---|---|---|---|
| [GHSA-ggr8-5vv4-36mx](https://github.com/advisories/GHSA-ggr8-5vv4-36mx) | `deepmerge-ts@7.1.5` | `<8.0.0` | `8.0.0` | Lock resolves `8.0.0` |
| [GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw) | `effect@3.21.0` | `<=3.22.0` | `3.22.1` | Lock resolves `3.22.1` |

The root manifest already had targeted overrides scoped only to `prisma > @prisma/config`; this phase did not add broad overrides or change Prisma major versions. npm 10.9.9 does not consistently re-resolve existing lock edges after an override change, so the two lock entries were regenerated from a clean npm 10.9.9 resolution and applied to the existing lock, preserving its other package versions. `npm ci` with npm 10.9.9 then succeeded against the resulting lock. Registry integrity hashes are recorded in `package-lock.json`.

Prisma CLI, Client, adapter and engines remain aligned at `6.19.3`; no schema, migration or engine version changed. Prisma Client generation, validation, the backend build and a PostgreSQL 18.4 disposable integration succeeded with the patched configuration dependencies. Prisma 7 was not adopted: its upgrade guide changes datasource configuration and driver-adapter initialization, so it is not a small dependency-only security fix. Prisma 7.10.1's `@prisma/config` uses `deepmerge-ts@8.0.2` but pins `effect@3.20.0`, which remains in the reported affected range; a major upgrade alone would not clear both advisories.

### Phase 4.7 verification

| Check | Result |
|---|---|
| Before `npm audit --json` | 4 high package nodes, 2 underlying advisories; zero critical/moderate |
| Before `npm audit --omit=dev --json` | Same 4 high package nodes; the optional-peer/dev-optional Prisma CLI path is represented in the production lock |
| After `npm audit` | Exit 0, zero vulnerabilities |
| After `npm audit --omit=dev` | Exit 0, zero vulnerabilities |
| `npm ls prisma @prisma/client @prisma/engines --all` | All three `6.19.3` |
| Prisma validation | Passed; no database connection required |
| Backend build / Prisma Client generation | Passed, Client `6.19.3` |
| Full backend `npm test` | Exit 0; the generic full-schema test explicitly skipped persistence because policy/provider gates remain closed |
| `npm run test:attendance-station` | Passed |
| `npm run test:biometric-private-mtls` | Passed; health-only test, no model inference |
| `npm run test:biometric-sface-route-postgres` | Passed 20 synthetic route cases on disposable loopback PostgreSQL 18.4 (`ncc_biometric_test_phase47_20261212_0643`); database dropped and post-drop count was zero |
| Primary Docker build | Passed; clean `npm ci` and `npm prune --production` each reported zero vulnerabilities |
| Built image dependency check | `@tensorflow/tfjs-node` and `@vladmandic/face-api` absent; Prisma Client and engines retained |
| `git diff --check` | Passed in backend and frontend worktrees |

### Residual risk and planned follow-up

Prisma 6 is no longer in Prisma's supported security-maintenance line. The targeted dependency fix clears the current npm advisories but does not replace a planned, reviewed Prisma 7 migration. That migration must align CLI, Client, adapter and engine packages; move datasource URL/direct URL configuration out of schema fields; and update all `PrismaClient` construction sites. No migration or application behavior change was made in this phase. The isolated legacy FaceAPI runtime still has its own six visible advisories (one critical, three high, two moderate) and remains disabled. All biometric, model, PAD, provider and 1:N policy gates remain closed.
