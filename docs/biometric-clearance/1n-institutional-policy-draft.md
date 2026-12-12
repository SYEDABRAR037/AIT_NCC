# AIT NCC — Optional Face Attendance Policy (Draft)

**Status: DRAFT — NOT APPROVED, NOT PUBLISHED, NOT ACTIVE**
**Policy version/hash/publication date:** PENDING owner approval
**Institutional project permission:** confirmed by the project owner; this does not approve this policy, model rights, individual consent, or a real test.

This draft describes the proposed automatic **1:N roster-identification** purpose. It is not an operative privacy notice or legal determination. Do not collect or process biometric data under this draft.

## Purpose and permitted use

If separately approved and enabled, the NCC attendance station would compare a live face presentation against encrypted templates of cadets who are individually opted in and eligible for the active attendance session. The server would identify a unique roster member and submit attendance through the existing authorized session writer. The system must not be used for surveillance, general identity search, discipline, grading, access control, or any purpose that has not been explicitly reviewed and approved.

A match is limited to a server-derived session roster. Staff do not choose the identity for each automatic scan. No browser-supplied identity, embedding, match result, or PAD result is trusted.

## Voluntary participation and alternative

Participation and enrollment must be optional. A cadet who declines, withdraws, lacks an enrollment, or cannot use the camera must have access to the established manual attendance process without penalty. The institution must document how staff apply the same attendance rules to both paths.

The system must explain that 1:N means one presented face is compared with multiple opted-in identities in the authorized active roster. This is different from 1:1 verification against a cadet selected beforehand.

## Data and processing

The proposed flow processes five temporary JPEG captures for enrollment and three fresh JPEG frames for each attendance scan. Face detection, descriptor generation, quality checks, PAD and matching run on the approved server-side local service. Raw captures must be held only temporarily in memory and must not be persisted or written to logs.

The backend stores an encrypted FaceAPI descriptor and the minimum enrollment metadata needed to bind it to the subject, exact consent grant, policy version/hash, provider/model version, and lifecycle/audit state. Attendance and security audit records may contain identity, session, operator, outcome and timing metadata. The owner must approve this inventory and whether any additional diagnostic metadata is necessary before publication.

## Retention, revocation and deletion

- Template retention period and event/audit retention period: **PENDING owner decision**.
- Deletion trigger and completion deadline after withdrawal, account closure, ineligibility, or request: **PENDING owner decision**.
- Backup, replica, export and disaster-recovery deletion schedule and confirmation method: **PENDING owner decision**.
- The published notice must distinguish immediate blocking of future matching from physical deletion and backup expiry. Do not promise a deletion timeline until those mechanisms and service obligations are verified.
- Withdrawal must be subject-authored through the authenticated cadet account, bind to that subject and purpose, block future roster matching, and invoke the established enrollment revocation/deletion lifecycle. Staff cannot grant or renew consent for a cadet.

## Access, accountability and security

Access must be least-privilege and session-scoped. The backend derives operator identity and role from authenticated server-side records, derives the eligible roster from assignments and session state, and keeps decrypted descriptors in short-lived server memory. The browser must never receive the roster gallery or templates. The owner/security reviewer must approve the final role-to-action and support-access matrix.

- Data controller, processor roles, accountable institutional office and named contact: **PENDING**.
- Authorized staff groups and support personnel with any record/status access: **PENDING formal confirmation**.
- Encryption/key custody, access review, incident response owner and notification procedure: **PENDING security-owner approval**.
- Grievance channel, response time, correction/appeal procedure and records: **PENDING**.

## Minors and participants needing additional safeguards

Do not enroll or scan a minor in a real pilot until the institution has approved a specific age/guardian/assent process, verified authority to consent, and determined how voluntariness is protected in a cadet reporting relationship. The current consent implementation does not provide guardian consent. This draft does not infer that guardian consent alone is sufficient. The first real technical volunteer, if later approved, must be a separately consenting adult who is not an NCC cadet.

## Legal and privacy review

Institutional privacy/legal reviewers must determine the applicable legal basis, notice, data-subject rights, processor arrangements, security obligations, retention/deletion duties and treatment of minors for the actual deployment context. This draft is not legal advice and makes no claim that those requirements have been satisfied.

## Evidence required before publication

1. Owner-approved purpose, scope, optionality and prohibited uses.
2. Approved retention and deletion schedule, including backups.
3. Named controller/contact and grievance/incident paths.
4. Approved access matrix, key custody and incident procedure.
5. Approved minors/guardian/assent rule.
6. Legal/privacy review record and publication/effective date.
7. Exact immutable policy version and SHA-256 published by the backend.
8. Verified withdrawal and deletion behavior with a disposable local database.
9. Separate model-rights, security and evaluation sign-offs.

The current backend source sets BIOMETRIC_1_TO_N_POLICY_PUBLISHED to false; this file does not change it.
