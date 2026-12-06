const CAMERA_ERRORS = {
  NotAllowedError: 'The browser denied camera permission. Allow camera access for this site in browser settings, then retry.',
  PermissionDeniedError: 'The browser denied camera permission. Allow camera access for this site in browser settings, then retry.',
  NotFoundError: 'No camera was found. Connect or enable a camera, then retry.',
  DevicesNotFoundError: 'No camera was found. Connect or enable a camera, then retry.',
  NotReadableError: 'The camera could not be read. It may be in use by another app; close that app and retry.',
  TrackStartError: 'The camera could not be started. It may be in use by another app; close that app and retry.',
  OverconstrainedError: 'The camera does not support the requested settings. Try another camera or restart the preview.',
  AbortError: 'The camera request was interrupted. Retry the preview.',
  MediaPlaybackError: 'The camera opened, but the browser could not decode or display its live video stream. Retry or choose another camera.',
  SecurityError: 'The browser blocked camera access for security reasons. Use localhost or HTTPS and allow camera access.',
};

export function localCameraErrorMessage(error) {
  const name = typeof error?.name === 'string' && error.name ? error.name : 'UnknownError';
  const reason = CAMERA_ERRORS[name] || 'The camera could not be started. Check browser permissions and whether another app is using it.';
  return `${reason} Browser error: ${name}.`;
}

export function localCameraContextError({ secureContext, hostname = '' }) {
  const loopback = ['localhost', '127.0.0.1', '::1'].includes(String(hostname).toLowerCase());
  if (!secureContext && !loopback) {
    return 'Camera access requires a secure context. Open this local page through localhost or use HTTPS. Browser error: InsecureContext.';
  }
  return '';
}
