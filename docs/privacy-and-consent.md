# Biometric privacy and consent status

The existing backend has subject-bound consent records, policy version/hash,
withdrawal, enrollment metadata, encrypted template support, and audit logging.
The current policy deliberately refuses guardian consent pending institutional
policy. Consent is not equivalent to provider clearance, and the project owner
cannot consent for individual cadets.

The enrollment UI currently explains that biometric enrollment is unavailable;
it does not request camera permission or capture/store images. Keep that behavior
until the provider/PAD and institutional gates are cleared. Ordinary account
registration and manual attendance cannot depend on biometric consent.

If an approved implementation is later activated, it must have a documented
retention schedule, key rotation/recovery procedure, access and deletion audit,
withdrawal/re-enrollment handling, and a tested path that clears both encrypted
templates and any temporary service gallery. Raw images must not be retained by
default. No consent, enrollment, face capture, or real biometric database write
was performed in this task.
