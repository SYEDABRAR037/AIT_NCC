# Troubleshooting

- **Camera permission denied:** check browser site permission and operating-system privacy settings; reload after granting permission. Use manual attendance if the device or policy blocks the camera.
- **Phone camera unavailable:** camera access on another device requires HTTPS. Use the college PC’s approved HTTPS address; do not expose the dev server directly to the internet.
- **Camera disconnected:** reconnect/select the camera and retry. Ended tracks must be stopped; reopen the scanner if recovery does not work.
- **Poor lighting or blur:** face the light source, remove obstructions where appropriate, hold still and center one face. Do not lower thresholds merely to force acceptance.
- **Face service down:** verify the local health page, then the face-service container/log status. The face-service should be on the private backend network, not exposed to LAN clients. Continue with manual attendance.
- **Slow scans:** check CPU load, camera resolution, model status and network round trip. Measure p50/p95 using only the local JSONL metrics summary. Do not weaken matching or liveness thresholds to reduce latency.
- **False reject:** have an authorized operator verify the person and use manual attendance with the usual audit controls. Record the local diagnostic outcome only if the local diagnostics opt-in is enabled.
- **Unexpected MATCH for a printed/phone/replayed image:** stop the volunteer test immediately, preserve the non-identifying metrics record, and treat it as a release blocker. Do not use the system for attendance until investigated.
- **Lost encryption key:** restore the matching controlled key backup. If unavailable, templates are unusable and require deletion/re-consent/re-enrollment after approval.
- **Database restore:** use the documented isolated restore drill. Restore database and key as separate controlled materials; never test against a live NCC database.
