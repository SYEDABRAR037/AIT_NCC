# ANO / Administrator Guide

**Status:** local handover draft; review against the institution’s approved operating procedure before use.

## Install and start

Use the commands in [`../LOCAL_RUN_GUIDE.md`](../LOCAL_RUN_GUIDE.md) or the single-PC installation guide when available. Keep the installation env file outside Git, restrict access to the college PC administrator, and verify all health checks before a parade. Biometric volunteer mode is a separate local-only opt-in; it is not production clearance.

## Accounts and roles

Create staff accounts through the approved account workflow. Give each person their own account; do not share credentials. The initial ANO account must be created by the guarded first-run tool and a password chosen interactively. Never store passwords, OTPs or recovery codes in this guide.

## SW / SD assignment

Use the authoritative NCC record as evidence. Assign SW (Senior Wing) or SD (Senior Division) from the ANO directory controls and supply the reference required by the API. Bulk assignment applies the same category to the selected approved cadets and writes an audit event for each cadet. Leave the category unclassified when the record cannot be verified; do not infer it from a name, platoon or photograph.

## Reports

Reports include present, absent, excused, pending and category totals. PRESENT and MANUAL_PRESENT count as present. An existing present record is retained if leave is approved later. A report marked incomplete classification has unclassified cadets; do not represent its SW/SD subtotals as a complete split.

## Backups and key custody

Follow the local install backup and restore procedure and retain an off-machine copy of database backups. Store `BIOMETRIC_ENCRYPTION_KEY` material separately from the database backup, under the institution’s approved key custodian. A database backup without its matching key cannot restore usable templates. See [Retention and deletion](RETENTION_AND_DELETION.md) and [Troubleshooting](TROUBLESHOOTING.md).

## Operational approval

Before any volunteer session, attach the approval evidence listed in [Approval checklist](APPROVAL_CHECKLIST.md). Production biometric activation requires a separate institutional decision. Manual attendance remains the operational fallback.
