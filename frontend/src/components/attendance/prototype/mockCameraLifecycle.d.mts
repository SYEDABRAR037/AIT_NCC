import type { MockCameraAdapter, MockCameraDevice } from './mockCameraAdapter.mjs';

export interface MockCameraLifecycleSnapshot {
  devices: MockCameraDevice[];
  selectedDeviceId: string;
  selectedDeviceLabel: string;
  permission: 'idle' | 'checking' | 'granted' | 'denied' | 'unavailable';
  loading: boolean;
  error: string;
  previewFrame: string | null;
  previewFrameIndex: number;
}

export class MockCameraLifecycle {
  constructor(adapter: MockCameraAdapter, publish: (snapshot: MockCameraLifecycleSnapshot) => void);
  readonly snapshot: MockCameraLifecycleSnapshot;
  readonly mode: string | null;
  start(mode: string): Promise<void>;
  setMode(mode: string): Promise<void>;
  retry(): Promise<void>;
  selectCamera(deviceId: string): Promise<void>;
  nextFrame(): void;
  stop(): void;
  dispose(): void;
}
