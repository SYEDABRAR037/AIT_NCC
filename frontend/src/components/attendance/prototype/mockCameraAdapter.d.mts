export type MockPermissionState = 'granted' | 'denied' | 'unavailable';

export interface MockCameraDevice {
  deviceId: string;
  label: string;
}

export interface MockCameraStream {
  id: string;
  deviceId: string;
  label: string;
  previewFrame: 'synthetic-frame-placeholder';
  previewFrames: readonly ['synthetic-frame-placeholder', 'synthetic-frame-placeholder-2'];
  readonly released: boolean;
  release(): void;
}

export interface MockCameraAdapter {
  listCameras(): Promise<MockCameraDevice[]>;
  requestPermission(): Promise<MockPermissionState>;
  open(deviceId: string): Promise<MockCameraStream>;
}

export function createMockCameraAdapter(options?: {
  permission?: MockPermissionState;
  cameraCount?: number;
}): MockCameraAdapter;
