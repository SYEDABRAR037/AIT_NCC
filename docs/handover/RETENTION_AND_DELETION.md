# Retention, deletion and encryption key operations

## Current deletion behavior

- Cadet withdrawal revokes active consent, marks enrollment REVOKED, clears its encrypted template field, deletes legacy `BiometricTemplate` rows, and writes an audit event in one transaction.
- An audited cadet deactivation/pass-out now performs the same consent revocation and ciphertext removal, with a separate audit event inside the status transaction.
- Audit and consent history are retained as records of the decision; they do not contain the biometric embedding.
- No timed retention/purge job is implemented in this package. The institution must set a retention period and approve a scheduled deletion process before deployment.

## Key custody

Generate a 32-byte random AES key with a cryptographically secure generator and encode it as required by the backend configuration. Keep the active key and recovery copies in an institution-approved secret manager or encrypted offline medium. Assign a named custodian and at least one controlled backup custodian. Never commit the key, put it in a database backup, send it in chat, or include it in logs.

The encrypted template envelope stores a key ID. The configured keyring maps key IDs to AES-256-GCM keys and selects one active key for new encryption. For rotation, add a new key ID while retaining the old key, switch the active ID, then use a reviewed offline/backend re-encryption procedure to decrypt and re-encrypt each retained template with integrity checks and audit. Remove the old key only after all rows are verified under the new key and the old backup-retention window is approved. **No bulk rotation command is currently provided; do not improvise one against live data.**

If every copy of a key is lost, encrypted templates are unusable. They cannot be recovered from ciphertext alone; affected cadets need fresh consent and re-enrollment after approval.

## Backup and restore

Back up PostgreSQL and the encryption key separately, with separate access controls. Test restoring a database backup and its matching key into an isolated local environment before relying on recovery. A database-only restore does not restore usable biometric enrollment.
