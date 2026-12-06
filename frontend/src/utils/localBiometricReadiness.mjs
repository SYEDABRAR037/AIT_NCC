export function isLoopbackHost(hostname = '') {
  return ['localhost', '127.0.0.1', '::1'].includes(String(hostname).toLowerCase());
}

export function isLocalVolunteerUiEnabled({ development, flag, hostname }) {
  return Boolean(development && flag === 'true' && isLoopbackHost(hostname));
}

export function localReadinessMessage(reason) {
  const messages = {
    FLAG_OFF: 'Local biometric opt-in is off. Turn on the local volunteer flags to use the face scanner.',
    HOSTED_RUNTIME_BLOCKED: 'Local biometric mode is blocked outside a local development backend.',
    SERVICE_CONFIG_INVALID: 'The backend local face-service configuration is invalid.',
    FACE_SERVICE_UNREACHABLE: 'The backend cannot reach the local face service.',
    MODEL_ARTIFACTS_NOT_CLEARED: 'The face-service model artifacts have not passed the local integrity check.',
    MODEL_MISSING: 'The face-service models are missing or not ready.',
    ACTIVE_LIVENESS_UNAVAILABLE: 'The face-service models are ready, but the server-side blink detector is missing or unavailable.',
    BACKEND_UNAVAILABLE: 'The local backend could not return biometric readiness. Confirm it is running and retry.',
    READY: 'Local face service and models are ready. Session gallery and scanner-lease status are checked when the scanner opens.',
  };
  return messages[reason] || 'Backend biometric readiness could not be checked.';
}

export function isLocalScannerReady({ localMode, readiness }) {
  return Boolean(localMode && readiness?.reason === 'READY' && readiness?.modelReady === true);
}
