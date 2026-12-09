function stopTracks(stream) {
  for (const track of stream?.getTracks?.() || []) {
    try { track.stop(); } catch { /* Stream cleanup is best effort. */ }
  }
}

/** Owns one camera stream and rejects streams returned by obsolete requests. */
export class CameraStreamLifecycle {
  constructor({ mediaDevices, onStream } = {}) {
    this.mediaDevices = mediaDevices;
    this.onStream = onStream;
    this.requestId = 0;
    this.activeStream = null;
    this.disposed = false;
  }

  async start(constraints) {
    if (this.disposed) return null;
    const requestId = ++this.requestId;
    stopTracks(this.activeStream);
    this.activeStream = null;
    this.onStream?.(null);

    try {
      const stream = await this.mediaDevices.getUserMedia(constraints);
      if (this.disposed || requestId !== this.requestId) {
        stopTracks(stream);
        return null;
      }
      this.activeStream = stream;
      this.onStream?.(stream);
      return stream;
    } catch (error) {
      if (this.disposed || requestId !== this.requestId) return null;
      throw error;
    }
  }

  isActive(stream) {
    return !this.disposed && Boolean(stream) && this.activeStream === stream;
  }

  get isDisposed() {
    return this.disposed;
  }

  stop() {
    this.requestId += 1;
    stopTracks(this.activeStream);
    this.activeStream = null;
    if (!this.disposed) this.onStream?.(null);
  }

  dispose() {
    if (this.disposed) return;
    this.requestId += 1;
    this.disposed = true;
    stopTracks(this.activeStream);
    this.activeStream = null;
  }
}
