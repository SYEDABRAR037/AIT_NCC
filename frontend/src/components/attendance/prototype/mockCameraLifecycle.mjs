/** Coordinates synthetic camera sessions without accessing browser camera APIs. */
export class MockCameraLifecycle {
  constructor(adapter, publish) {
    this.adapter = adapter;
    this.publish = publish;
    this.mode = null;
    this.generation = 0;
    this.session = null;
    this.disposed = false;
    this.snapshot = {
      devices: [],
      selectedDeviceId: '',
      selectedDeviceLabel: '',
      permission: 'idle',
      loading: false,
      error: '',
      previewFrame: null,
      previewFrameIndex: 0,
    };
  }

  current(generation) {
    return !this.disposed && this.generation === generation;
  }

  update(patch) {
    if (this.disposed) return;
    this.snapshot = { ...this.snapshot, ...patch };
    this.publish(this.snapshot);
  }

  releaseSession() {
    const session = this.session;
    this.session = null;
    if (session) {
      try { session.release(); } catch { /* A mock release must not strand the UI. */ }
    }
  }

  async start(mode = this.mode) {
    if (this.disposed) return;
    this.mode = mode;
    const generation = ++this.generation;
    this.releaseSession();
    this.update({
      devices: [], selectedDeviceId: '', selectedDeviceLabel: '', permission: 'checking',
      loading: true, error: '', previewFrame: null, previewFrameIndex: 0,
    });

    try {
      const devices = await this.adapter.listCameras();
      if (!this.current(generation)) return;
      const device = devices[0];
      this.update({ devices, selectedDeviceId: device?.deviceId || '', selectedDeviceLabel: device?.label || '' });
      if (!device) {
        this.update({ permission: 'unavailable', error: 'No synthetic camera is available in this prototype.' });
        return;
      }

      const permission = await this.adapter.requestPermission();
      if (!this.current(generation)) return;
      this.update({ permission });
      if (permission !== 'granted') {
        this.update({ error: permission === 'denied'
          ? 'Mock camera permission was denied. Retry the simulated permission check.'
          : 'Mock camera preview is unavailable.' });
        return;
      }

      const session = await this.adapter.open(device.deviceId);
      if (!this.current(generation)) {
        session.release();
        return;
      }
      this.session = session;
      const frame = session.previewFrames?.[0] ?? session.previewFrame ?? null;
      this.update({ previewFrame: frame, previewFrameIndex: 0 });
    } catch {
      if (this.current(generation)) {
        this.releaseSession();
        this.update({ permission: 'unavailable', error: 'The synthetic preview could not be initialized. Retry the mock adapter.' });
      }
    } finally {
      if (this.current(generation)) this.update({ loading: false });
    }
  }

  async setMode(mode) {
    if (this.disposed || mode === this.mode) return;
    return this.start(mode);
  }

  async retry() {
    return this.start(this.mode);
  }

  async selectCamera(deviceId) {
    if (this.disposed || !this.snapshot.devices.some((device) => device.deviceId === deviceId)) return;
    const generation = ++this.generation;
    this.releaseSession();
    const device = this.snapshot.devices.find((candidate) => candidate.deviceId === deviceId);
    this.update({
      selectedDeviceId: deviceId,
      selectedDeviceLabel: device?.label || '',
      loading: true,
      error: '',
      previewFrame: null,
      previewFrameIndex: 0,
    });
    try {
      const session = await this.adapter.open(deviceId);
      if (!this.current(generation)) {
        session.release();
        return;
      }
      this.session = session;
      const frame = session.previewFrames?.[0] ?? session.previewFrame ?? null;
      this.update({ previewFrame: frame, previewFrameIndex: 0 });
    } catch {
      if (this.current(generation)) this.update({ error: 'The selected synthetic preview could not be opened. Retry the mock adapter.' });
    } finally {
      if (this.current(generation)) this.update({ loading: false });
    }
  }

  nextFrame() {
    if (this.disposed || !this.session) return;
    const frames = this.session.previewFrames || [this.session.previewFrame];
    if (!frames.length) return;
    const index = (this.snapshot.previewFrameIndex + 1) % frames.length;
    this.update({ previewFrame: frames[index], previewFrameIndex: index });
  }

  stop() {
    if (this.disposed) return;
    ++this.generation;
    this.releaseSession();
    this.update({ loading: false, permission: 'idle', error: '', previewFrame: null, previewFrameIndex: 0 });
  }

  dispose() {
    if (this.disposed) return;
    ++this.generation;
    this.releaseSession();
    this.disposed = true;
  }
}
