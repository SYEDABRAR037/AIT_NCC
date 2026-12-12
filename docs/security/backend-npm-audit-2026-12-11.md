# Backend production dependency audit — 11 December 2026

This is a local audit of the dirty backend worktree's current package manifest and lockfile. It does not change or suppress findings. The full npm audit JSON captured by the same run is in [backend-npm-audit-2026-12-11.json](./backend-npm-audit-2026-12-11.json).

## Result

npm audit --omit=dev reports **4 affected package findings**: 1 critical, 1 high, 2 moderate. The tar package aggregate contains 34 advisory records (1 critical, 29 high, 4 moderate); this is why the package-level count is not the advisory-record count. A fresh audit after this review remained 4 (1 critical, 1 high, 2 moderate), a delta of zero.

| Finding | Installed version(s) / lock nodes | Dependency path | Severity/range |
|---|---|---|---|
| tar | 6.2.1 at node_modules/tar; 7.5.24 at node_modules/@mapbox/node-pre-gyp/node_modules/tar | @tensorflow/tfjs-node@4.22.0 -> tar ^6.2.1; @tensorflow/tfjs-node@4.22.0 -> @mapbox/node-pre-gyp@2.0.3 (scoped override) -> tar ^7.4.0 | Critical aggregate, <=8.0.1; advisories below |
| @tensorflow/tfjs-node | 4.22.0 | root production dependency; the audit aggregate is reached through vulnerable install dependencies rimraf and tar | High aggregate, >=0.1.12; npm's suggested 0.1.11 is a major downgrade, not an acceptable fix |
| rimraf | 2.7.1 | @tensorflow/tfjs-node@4.22.0 -> rimraf ^2.6.2; also reachable from development-only ts-node-dev | Moderate, 2.3.0–3.0.2 or 4.2.0–6.1.3 |
| glob | 7.2.3 | @tensorflow/tfjs-node@4.22.0 -> rimraf@2.7.1 -> glob ^7.1.3; development-only path also exists through ts-node-dev | Moderate, <=14.0.5 |

The audit's package nodes include both tar lock entries listed above. The existing node_modules tree was stale relative to the worktree lockfile when npm explain was inspected; clean-lock installation is therefore separately required and reported in the final delivery.

## All tar advisory records from this audit

| Severity | Advisory | Affected range | Title |
|---|---|---|---|
| HIGH | GHSA-34x7-hfp2-rc4v | <7.5.7 | node-tar Vulnerable to Arbitrary File Creation/Overwrite via Hardlink Path Traversal |
| HIGH | GHSA-8qq5-rm4j-mr97 | <=7.5.2 | node-tar is Vulnerable to Arbitrary File Overwrite and Symlink Poisoning via Insufficient Path Sanitization |
| HIGH | GHSA-83g3-92jg-28cx | <7.5.8 | Arbitrary File Read/Write via Hardlink Target Escape Through Symlink Chain in node-tar Extraction |
| HIGH | GHSA-qffp-2rhf-9h96 | <=7.5.9 | tar has Hardlink Path Traversal via Drive-Relative Linkpath |
| HIGH | GHSA-9ppj-qmqm-q256 | <=7.5.10 | node-tar Symlink Path Traversal via Drive-Relative Linkpath |
| HIGH | GHSA-r6q2-hw4h-h46w | <=7.5.3 | Race Condition in node-tar Path Reservations via Unicode Ligature Collisions on macOS APFS |
| MODERATE | GHSA-vmf3-w455-68vh | <=7.5.15 | node-tar applies PAX size override to intermediary GNU long-name/long-link headers, causing tar parser interpretation differential (file smuggling) |
| MODERATE | GHSA-w8wr-v893-vjvp | <=7.5.17 | node-tar: Process crash via PAX numeric path type confusion |
| CRITICAL | GHSA-23hp-3jrh-7fpw | <=7.5.18 | node-tar: Decompression/parse DoS via unlimited input |
| HIGH | GHSA-8x88-c5mf-7j5w | <=7.5.17 | node-tar: Negative tar entry size causes infinite loop in archive replace |
| MODERATE | GHSA-gvwx-54wh-qm9j | <=7.5.16 | node-tar: Uncaught Exception DoS via NUL byte in PAX path/linkpath records |
| HIGH | GHSA-r292-9mhp-454m | <=7.5.20 | node-tar: Uncontrolled recursion in mapHas/filesFilter allows uncatchable stack-overflow DoS via crafted long-path tar with member selection |
| HIGH | GHSA-25mm-r35j-6hgm | >=7.5.22 <8.0.0 | node-tar UnpackSync never completes sync-stream extraction after any failing entry (PEND/UNPEND imbalance) |
| HIGH | GHSA-mhqm-9wj8-w7r4 | <8.0.0 | node-tar: Symlink containment bypass via nested symlink + '..' (lexical linkpath check) |
| HIGH | GHSA-jmj2-9c5q-vw73 | >=7.5.5 <8.0.0 | node-tar: Symlink linkpath containment bypass via entry paths ending in '/.' |
| HIGH | GHSA-hqgx-p3r3-2cfg | <8.0.0 | node-tar: SymbolicLink extraction escapes the extraction directory on non-Windows hosts via a backslash separator differential |
| HIGH | GHSA-gvrf-jx37-rjv5 | <8.0.0 | node-tar: Symlink linkpath escape check is lexical: '..' after an in-archive symlink creates symlinks outside the extraction directory |
| HIGH | GHSA-6wwr-g865-f46r | >=7.5.22 <8.0.0 | node-tar: Nested symlink target can escape node-tar extraction root |
| HIGH | GHSA-4pf9-5fpx-xmr6 | >=7.5.5 <8.0.0 | node-tar: Symlink target escapes the extraction directory through an in-archive symlink chain |
| HIGH | GHSA-3wwj-8j6r-q339 | >=7.5.5 <8.0.0 | node-tar: Symlink containment bypass via chained symlinks lets tar.x() create links that resolve outside the extraction directory (regression since 7.5.5) |
| HIGH | GHSA-98v3-7xjr-fg83 | >=7.5.22 <8.0.0 | node-tar async extraction deadlocks permanently when an entry's linkpath is a hierarchical relative of its own path |
| HIGH | GHSA-wpwg-r92p-fjjh | <8.0.0 | node-tar: Incomplete NUL-byte truncation in ustar, GNU, and PAX names causes name differentials and async crashes |
| HIGH | GHSA-rgjp-p5j7-w36x | >=7.5.0 <8.0.0 | node-tar parses PAX extended headers by newline-splitting instead of length-delimiting, causing record dropping and forged-field injection |
| HIGH | GHSA-qv2w-fc3h-pm27 | <8.0.0 | node-tar: Archive framing differential from PAX size still being applied to GNU/PAX meta entries via ReadEntry and related size/precedence inconsistencies |
| MODERATE | GHSA-p96f-8xj2-g85p | >=7.0.0 <8.0.0 | node-tar: ReadEntry pending PAX size reapplication permits metadata-body file smuggling  |
| HIGH | GHSA-mpg7-vg3p-wc3m | <8.0.0 | node-tar: Newline injection in PAX extended-header records enables entry-attribute forgery (path overwrite → npm postinstall RCE on Windows) |
| HIGH | GHSA-ffhw-4r4q-5cwv | <8.0.0 | node-tar: Global PAX extended header injects attacker-controlled linkpath into tar.Parser entries, bypassing strict-mode validation |
| HIGH | GHSA-7c32-79xj-j3jp | <8.0.2 | node-tar: A small archive exhausts memory or CPU through path-reservation bookkeeping |
| HIGH | GHSA-72fp-85cc-g945 | >=7.5.22 <8.0.0 | node-tar crashes the process with an uncaught exception on a 4-byte zstd magic header when the Node runtime lacks native zstd |
| HIGH | GHSA-xm6h-2993-3ch9 | <8.0.0 | node-tar PathReservations.getDirs() quadratic memory amplification via unbounded symlink linkpath depth — uncatchable OOM process kill |
| HIGH | GHSA-9hmx-4f52-v64x | <8.0.0 | node-tar: Decompression within the ratio limit is buffered in memory without backpressure, and zero-size entries queue without bound |
| HIGH | GHSA-9239-v992-p74f | <8.0.0 | node-tar: Denial of service via unbounded memory allocation bypassing maxDecompressionRatio |
| HIGH | GHSA-5qxq-cgm8-6j7r | <8.0.0 | node-tar async extract: deep symlink linkpath reaches quadratic getDirs, causing uncatchable heap-exhaustion DoS |
| HIGH | GHSA-343g-5v7x-x325 | <8.0.0 | node-tar: Uncapped linkpath drives quadratic getDirs in async path reservation causing uncatchable OOM DoS |

## Runtime and installation scope

The backend's gated FaceAPI service imports @tensorflow/tfjs-node@4.22.0 and the FaceAPI Node build for actual server inference; this package is a production runtime dependency. TensorFlow's install script uses its transitive tar, rimraf and related packages to prepare the native library. The inspected tfjs-node resource helper pipes the download response into tar.x, and the install script promisifies rimraf. Those are package-install / native-runtime setup paths; the NCC request-handling code does not import tar, rimraf or glob. Nevertheless, the native package is part of production install and the vulnerable extraction surface must be treated as an installation risk.

npm view showed 4.22.0 is the latest stable tfjs-node version available at review time. The only later metadata found was 4.23.0-rc.0, whose package metadata still declares @mapbox/node-pre-gyp 1.0.9, tar ^6.2.1, rimraf ^2.6.2 and adm-zip ^0.5.2. It is a prerelease and does not remove these vulnerabilities.

A pure-JavaScript TensorFlow CPU backend exists, but it is not a drop-in replacement here: the selected FaceAPI Node bundle imports @tensorflow/tfjs-node, and the current inference adapter uses tf.node.decodeImage. Adopting a pure-JS CPU backend would require a separately validated FaceAPI runtime entry, JPEG decoder and backend registration. Actual model loading, output equivalence and performance benchmarking require inference and remain prohibited until model/privacy clearance. Therefore no pure-JS alternative was installed or kept.

A prior isolated experiment forcing tar 8 into the tfjs-node consumer failed its install script with TypeError: dest.on is not a function in tfjs-node/scripts/resources.js, because that consumer pipes into tar.x as a writable stream. No global tar 8 override is present. Do not force that major version into these consumers.

## Existing fixes already present in the dirty manifest

This review preserved existing user changes: ts-node-dev is dev-only; a scoped tfjs-node override updates @mapbox/node-pre-gyp to 2.0.3 and adm-zip to 0.6.1; Prisma config overrides pin deepmerge-ts 8.0.0 and effect 3.22.1. The current production audit no longer reports the adm-zip issues; Prisma is a dev dependency and is excluded from this production-only audit. These entries were not broadened or changed in this task.

No additional safe fix was established. A compatible upstream stable TensorFlow release is not available; scoped rimraf/glob overrides would still leave the critical tar findings and have not been proven compatible with the tfjs install script. The smallest proper remediation is an upstream tfjs-node package update that refreshes its vulnerable extraction dependencies while preserving its native binary contract, followed by a clean install, build, runtime import, regression and model-equivalence tests. Until then this remains an open dependency-security blocker.
