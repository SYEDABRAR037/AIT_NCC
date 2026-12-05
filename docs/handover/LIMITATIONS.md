# Known limitations and risks

- Open-source passive liveness is not a reliable defense against every mask, deepfake, replay, or sophisticated presentation attack. Do not assume attack-proof operation.
- Recognition accuracy varies with lighting, camera quality, pose, age, and hardware. Measure false accepts and false rejects on an institution-approved volunteer set before any later activation decision.
- Training-data provenance for selected model weights is unresolved and remains a documented risk.
- Operator supervision and an identity check remain necessary during local volunteer testing. Manual attendance is always the fallback.
- The three-second scan time is a target, not a verified guarantee. Local device measurements are still required.
- No real-device spoof checklist has been passed in this handover. Production biometric use remains disabled pending approvals and test evidence.
- Local diagnostics and volunteer flags must never be copied into production configuration.
