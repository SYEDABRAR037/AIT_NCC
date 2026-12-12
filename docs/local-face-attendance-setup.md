# Local face attendance setup — currently blocked

**Do not enable real processing or collect a volunteer sample yet.**
Model artifact/training-data rights and performance evaluation are NO-GO in
biometric-model-clearance.md. Institutional project permission is confirmed;
this is not being requested again. Individual adult subject consent remains
mandatory after the remaining gates close.

## Required isolated environment after clearance

- Local frontend and backend only.
- Face service bound to 127.0.0.1:8765 or the supplied local Compose file,
  which publishes its port only on host loopback.
- Dedicated disposable local PostgreSQL database with no NCC or real-person
  records. DATABASE_URL and DIRECT_URL must resolve to the same loopback
  hostname, port, and database.
- Never use Supabase, Render, Netlify, a shared developer database, or any
  production resource.
- Keep .env.local, database credentials, encryption keys, model files,
  manifests and volunteer test files outside Git with restrictive permissions.
- Hosted-runtime markers, local-only safeguards, exact service authentication
  and database identity checks must remain in force.

## Placeholder configuration inventory

The following names describe later local-only setup; values are deliberately
not supplied:

<pre>
DATABASE_URL=&lt;postgresql URL for disposable loopback database&gt;
DIRECT_URL=&lt;same exact loopback database target&gt;
BIOMETRICS_ENABLED=false
BIOMETRIC_LOCAL_VOLUNTEER_MODE=false
VITE_LOCAL_BIOMETRIC_VOLUNTEER_MODE=false
FACE_SERVICE_MODE=&lt;unset until clearance&gt;
FACE_MODEL_ARTIFACTS_CLEARED=false
FACE_SERVICE_URL=http://127.0.0.1:8765
FACE_SERVICE_SECRET=&lt;random local-only secret; never commit&gt;
BIOMETRIC_ENCRYPTION_KEYS=&lt;local-only base64 key map; never commit&gt;
BIOMETRIC_ENCRYPTION_ACTIVE_KEY_ID=&lt;local-only key identifier&gt;
BIOMETRIC_MODEL_NAME=&lt;pinned model identifier&gt;
BIOMETRIC_MODEL_VERSION=&lt;pinned checkpoint/revision&gt;
BIOMETRIC_CONSENT_POLICY_VERSION=&lt;published exact policy version&gt;
MATCH_MIN=&lt;existing policy value; do not lower or tune without review&gt;
</pre>

Do not turn any false gate on merely to conduct setup. The model artifact flag
is not a substitute for documented legal, privacy and evaluation clearance.
There is currently no command sequence to launch live inference safely.

## Volunteer safeguards after blockers close

Use one separately consenting adult volunteer who is not an NCC cadet. The
volunteer must authenticate as the subject, review the current policy, grant
their own consent, and be told that manual attendance is available. Staff may
select the synthetic/local identity for enrollment; automatic attendance
identifies it from the isolated authorized roster without per-cadet selection. Capture
only the minimum frames for the explicitly approved test, never retain raw
frames, and never log images, embeddings, decrypted templates, credentials, or
consent secrets. Verify withdrawal and deletion before ending the exercise,
then destroy the disposable database and local artifacts according to the
approved retention plan.

## Intended local end-to-end steps once authorized

1. Verify database target is a newly created disposable loopback database.
2. Start local backend and face service with loopback-only URLs and the existing
   authenticated service boundary.
3. Adult subject grants consent in their own authenticated test identity.
4. Staff selects the same identity and confirms five-frame enrollment; backend
   processes samples and stores only an encrypted server-generated template.
5. Staff opens an active session and starts the automatic scanner once. Each
   consenting, eligible cadet is identified against the authorized session
   roster; staff does not select a cadet for every scan.
6. Capture exactly three frames for one presented face; backend performs
   server-side 1:N identification, PAD and spoof-veto consensus. The scanner
   accepts a match only after the canonical attendance transaction commits.
7. Confirm attendance is unique and a second scan is rejected.
8. Confirm spoof suspicion, bad match, session/lease expiry, revocation,
   re-enrollment race, and service failure record no attendance.
9. Confirm manual attendance works independently.
10. Withdraw consent and verify subsequent verification is rejected and the
    associated template is deleted/revoked.

No step above has been executed with real camera input. The 1:N purpose is
currently unpublished, model rights remain pending, and the provider stays
disabled. Manual fallback remains available now.
