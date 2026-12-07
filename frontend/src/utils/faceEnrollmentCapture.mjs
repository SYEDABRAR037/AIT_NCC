export const ENROLLMENT_POSES = [
  { key: 'FRONT', label: 'Look straight at the camera' },
];
export const ENROLLMENT_SAMPLE_INTERVAL_MS = 1000;

export function enrollmentSampleCount(value) {
  return Number.isInteger(value) && value >= 3 && value <= 5 ? value : 3;
}

export function enrollmentPoses(count) {
  return Array.from({ length: enrollmentSampleCount(count) }, () => ENROLLMENT_POSES[0]);
}

export function enrollmentFailureMessage(reason) {
  return ({
    FACE_TOO_DARK: 'Too dark: move to brighter, even lighting.',
    FACE_BACKLIT: "Backlit: your face is too dark against the bright background. Face the light; don't sit with a window behind you.",
    FACE_TOO_FAR: 'Too far: move closer until your face fills more of the circle.',
    FACE_BLURRY: 'Blurry: hold still and wait for the camera to focus.',
    FACE_TOO_BRIGHT: 'Too bright: move away from direct light or glare.',
    FACE_QUALITY_SCORE_LOW: 'Sample quality is low. Face the light, avoid a bright window behind you, and re-enroll in better light.',
    LOW_QUALITY: 'Sample quality is low. Face the light, avoid a bright window behind you, and re-enroll in better light.',
    TURNED_TOO_FAR: 'Turned too far: face straight toward the camera for this frontal sample.',
    LIVENESS_FAILED: 'Liveness failed: remain still and try again in person.',
    MULTIPLE_FACES: 'Multiple faces: make sure only the cadet is visible.',
    NO_FACE: 'No face detected: center the face in the circle.',
    MODEL_UNAVAILABLE: 'The local model is unavailable; check the face service and model files.',
    FACE_SERVICE_UNAVAILABLE: 'The face service is unavailable; check its local health status.',
  })[reason] || `Sample not accepted (${reason}). Follow the pose prompt and try again.`;
}

export function enrollmentCaptureProgress(samplesCaptured, count, holdPercent = 0) {
  const safeCount = enrollmentSampleCount(count);
  return Math.min(100, (Math.min(samplesCaptured, safeCount) + Math.max(0, Math.min(100, holdPercent)) / 100) / safeCount * 100);
}

export function enrollmentHoldProgress(startedAt, now) {
  const elapsed = Math.max(0, now - startedAt);
  return { percent: Math.min(100, Math.round(elapsed / ENROLLMENT_SAMPLE_INTERVAL_MS * 100)), complete: elapsed >= ENROLLMENT_SAMPLE_INTERVAL_MS };
}
