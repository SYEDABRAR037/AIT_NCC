/** Synthetic camera adapter for isolated UI prototypes. It never opens a device. */
export function createMockCameraAdapter({ permission = 'granted', cameraCount = 2 } = {}) {
  let sequence = 0;
  const count = Math.max(0, Math.min(4, Number.isFinite(cameraCount) ? cameraCount : 0));

  return {
    async listCameras() {
      if (permission === 'unavailable') return [];
      return Array.from({ length: count }, (_, index) => ({
        deviceId: `synthetic-camera-${index + 1}`,
        label: index === 0 ? 'Mock front camera' : `Mock camera ${index + 1}`,
      }));
    },
    async requestPermission() {
      return permission;
    },
    async open(deviceId) {
      if (permission !== 'granted') throw new Error('MOCK_CAMERA_PERMISSION_NOT_GRANTED');
      const sequenceId = ++sequence;
      let released = false;
      return {
        id: `synthetic-preview-${sequenceId}`,
        deviceId,
        label: 'Synthetic preview only',
        previewFrame: 'synthetic-frame-placeholder',
        previewFrames: Object.freeze(['synthetic-frame-placeholder', 'synthetic-frame-placeholder-2']),
        release() { released = true; },
        get released() { return released; },
      };
    },
  };
}
