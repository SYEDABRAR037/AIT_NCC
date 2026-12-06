export function activeLivenessPrompt(action) {
  if (action === 'BLINK') return 'Blink once';
  if (action === 'TURN_LEFT') return 'Turn your head slightly left, then return to center';
  if (action === 'TURN_RIGHT') return 'Turn your head slightly right, then return to center';
  return '';
}

export function activeLivenessFailureMessage(code) {
  return ({
    BLINK_NOT_DETECTED: 'No blink detected in time. Please try again.',
    BLINK_TOO_EARLY: 'Blink was too early. Look at the camera, then blink once after the prompt.',
    FACE_CHANGED_DURING_CHALLENGE: 'Face changed during the challenge. One cadet must stay centered.',
    MULTIPLE_FACES: 'More than one face is visible. Scan one cadet at a time.',
    SPOOF_SUSPECTED: 'Spoof suspected. No attendance was recorded.',
    NOT_ENROLLED: 'This face is not enrolled for attendance.',
    GALLERY_EMPTY: 'No enrolled cadets are loaded for this session.',
    ALREADY_MARKED: 'Already marked present.',
    FACE_BACKLIT: "Face is too dark against the bright background. Face the light; don't sit with a window behind you.",
    FACE_TOO_DARK: 'Face too dark. Move to brighter, even light.',
    FACE_TOO_FAR: 'Face too far away. Move closer to the camera.',
    FACE_BLURRY: 'Face is blurry. Hold still and let the camera focus.',
    FACE_TOO_BRIGHT: 'Face is overexposed. Move away from glare.',
    LOW_QUALITY: 'Face image quality is too low. Improve the lighting and hold still.',
    FACE_QUALITY_SCORE_LOW: 'Sample quality is too low. Re-enroll in better light.',
    FACE_NOT_CENTERED: 'Center your face and look toward the camera.',
    NO_FACE: 'No face detected. Center your face in the circle.',
    MATCH_SCORE_LOW: 'Match score low. Face matching did not reach the current minimum.',
    MATCH_MARGIN_LOW: 'Match ambiguous. The best score was too close to another enrolled face.',
    NO_MATCH: 'No confident identity match. Use manual attendance if needed.',
    LIVENESS_FAILED: 'Spoof suspected. No attendance was recorded.',
    ACTIVE_CHALLENGE_UNAVAILABLE: 'Blink check unavailable. Use manual attendance or retry after service recovery.',
  })[code] || '';
}

export function scannerFailureTitle(code) {
  return activeLivenessFailureMessage(code) || 'Face scan could not be completed. Use manual attendance or retry.';
}

export function attendanceConfirmation(regimentalNumber, name) {
  return `${regimentalNumber} — ${name} — Marked Present`;
}
