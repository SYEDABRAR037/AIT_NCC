# Attendance and biometric permission matrix

| Capability | ADMIN_ANO | DRILL_INSTRUCTOR | PLATOON_SENIOR | SENIOR | CADET |
|---|---|---|---|---|---|
| View attendance | Unit scope | Assigned scope | Current assignment scope | Current `SeniorAssignment` scope | Own history |
| Operate/manual mark | Administrative | Existing route policy and assignment scope | Current assigned platoon | Current assigned cadets | No |
| Correct attendance | Existing backend policy | Existing backend policy | Existing backend policy | Existing backend policy | No |
| Assign SW/SD category | Yes, audited | No | No | No | No |
| Grant biometric consent for another person | No | No | No | No | No |
| Grant/withdraw own consent | Only as the subject | Only as the subject | Only as the subject | Only as the subject | Yes |
| Enroll or perform face attendance | Disabled pending provider and institutional clearance | Disabled | Disabled | Disabled | Disabled |

The backend must enforce assignments on every sensitive read/write. Session
ownership does not grant a scope exception. Current assignment changes take
effect on the next authorization check.

SW/SD assignments are restricted to `ADMIN_ANO`, with an evidence reference
recorded in the same transaction as the change audit. The reference is an
administrative attestation; this API does not independently validate the source
document.
