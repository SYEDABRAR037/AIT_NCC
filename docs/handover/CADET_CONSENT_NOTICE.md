# Optional biometric attendance notice — institutional review template

**Draft template only. The institution must review, adapt and approve this notice before collecting any biometric data. This is not legal advice.**

## What may be collected

For an approved volunteer pilot, the system may process temporary camera frames to assess face quality, presentation-attack/liveness signals and identity matching. Raw capture frames are not intended to be retained. A protected face representation (template/embedding) may be encrypted and stored by the backend. The system also records consent and enrollment metadata, attendance status, timestamps and an audit trail. Local diagnostics, when explicitly enabled, record non-identifying scan measurements only; they must not contain images, names, cadet IDs or embeddings.

## Why it is used and who can see it

The proposed purpose is optional identity verification for an authorized NCC attendance session. Authorized backend services perform matching; authorized NCC staff can operate attendance and see attendance records. Staff must not view, download or export biometric templates. The institution must identify the data owner and exact access list before a pilot.

## Retention and withdrawal

The proposed retention period must be set by the institution before use. The current application removes templates when consent is withdrawn or a cadet is deactivated/passed out; an enrollment status/audit record may remain to document revocation. Ask the ANO/data owner how to request deletion and what audit records remain. Withdrawal must not affect ordinary registration, login, or manual attendance.

## Voluntary participation

Participation must be optional. A cadet may choose manual attendance without disadvantage. If the cadet is a minor, the institution must determine and document whether guardian consent is required before any collection. No real cadet data should be used in development fixtures.

**Institution approval fields to complete:** data owner, retention period, contact for withdrawal, accessibility/manual alternative, minor/guardian process, approved provider/model versions, and pilot dates.
