# Backend dependency advisory review

Scope: dependency tree on `codex/local-face-run-validation-20261202` (base `e9ef3e9`). This report is for review only; no package versions were changed. The captured `npm audit` result contained seven advisories: four High and three Moderate, with no Critical findings.

| Package | Severity | Dependency path / affected version | Application reachability | Proposed action |
|---|---|---|---|---|
| `prisma` | High | Direct dev dependency, 6.19.3 | CLI/build-time tooling, not imported by request handlers; production image prunes dev dependencies per current build policy | Keep 6.x for this release; schedule a reviewed Prisma 7 migration separately because the available fix is a major upgrade. |
| `@prisma/config` | High | Transitive from Prisma 6.19.3 | Same development/configuration tooling boundary | Address with the planned Prisma major migration; no safe independent patch was reported. |
| `deepmerge-ts` | High | `@prisma/config` 6.19.3 → 7.1.5; GHSA-ggr8-5vv4-36mx affects versions below 8.0.0 | Only reached through Prisma configuration tooling; no application import found | Do not force an override across Prisma's dependency range. Update only with an upstream-compatible Prisma release. |
| `effect` | High | `@prisma/config` 6.19.3 → 3.21.0; GHSA-7589-6fvf-x4pw affects `<=3.22.0` | Only reached through Prisma configuration tooling; no application import found | Resolve with the same reviewed Prisma major migration; do not pin an incompatible transitive override. |
| `glob` | Moderate | `ts-node-dev` → `rimraf` 2.7.1 → `glob` 7.2.3; GHSA-c6wh-w8c3-cv3g | Not used in API handlers; reachable if the development tool chain invokes the affected glob behavior. `ts-node-dev` is currently listed under dependencies, so package presence may persist in production installs. | Move `ts-node-dev` to devDependencies in a separate reviewed packaging change, then rerun build/start tests; audit reports no direct fix for this advisory. |
| `rimraf` | Moderate | `ts-node-dev` → `rimraf` 2.7.1; advisory range includes this version | Development tool invocation only; no source imports found. Package presence is broader than needed because parent is a runtime dependency. | Same packaging change; no safe standalone fix was reported. |
| `ts-node-dev` | Moderate | Direct dependency 2.0.0; advisory inherited via its dependency tree | Used by the `dev` script, not request handlers; currently in `dependencies`, so remove from production installation by relocating it to devDependencies after validation. | Safe candidate for a separate package classification PR; do not auto-upgrade or replace without confirming local development workflows. |

The exact advisories available in the captured report were: `GHSA-ggr8-5vv4-36mx` (`deepmerge-ts`), `GHSA-7589-6fvf-x4pw` (`effect`), and `GHSA-c6wh-w8c3-cv3g` (`glob`). The other reported Prisma/config/tool advisories are transitive; consult the lockfile and a fresh registry audit immediately before any release because advisories can change.

## Minimal remediation sequence

1. In a dedicated PR, move `ts-node-dev` from `dependencies` to `devDependencies`; verify `npm ci`, backend build, local dev start, and production dependency pruning. This reduces production package presence without changing application code.
2. Keep the current Prisma 6 line until a separate Prisma 7 upgrade branch is prepared. Prisma 7 is a major upgrade: validate adapter/config migration, generate/validate schema, run all tests, and exercise the PostgreSQL 17 integration suite before adoption.
3. Do not use `npm audit fix`, `--force`, or transitive overrides as a substitute for these compatibility checks.

## Limitations

“Not reachable” here means no application request-handler import or invocation was found; it does not mean a vulnerable package is absent from every installation or that tooling supply-chain exposure is impossible. This is a static dependency/use review, not exploitability testing. No production or staging environment was inspected or changed.
