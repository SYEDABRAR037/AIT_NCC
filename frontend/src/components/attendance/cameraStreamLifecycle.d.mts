export class CameraStreamLifecycle {
  constructor(options: {
    mediaDevices?: Pick<MediaDevices, 'getUserMedia'>;
    onStream?: (stream: MediaStream | null) => void;
  });
  readonly isDisposed: boolean;
  start(constraints: MediaStreamConstraints): Promise<MediaStream | null>;
  isActive(stream: MediaStream | null): boolean;
  stop(): void;
  dispose(): void;
}
