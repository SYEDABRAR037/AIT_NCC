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
  })[code] || '';
}

export function attendanceConfirmation(regimentalNumber, name) {
  return `${regimentalNumber} — ${name} — Marked Present`;
}
