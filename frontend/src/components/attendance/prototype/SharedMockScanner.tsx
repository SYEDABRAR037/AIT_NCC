import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, ClipboardCheck, Lightbulb, RefreshCw, ShieldAlert, X } from 'lucide-react';
import { createMockCameraAdapter, type MockCameraAdapter, type MockCameraDevice, type MockCameraStream } from './mockCameraAdapter.mjs';
import './SharedMockScanner.css';

export type MockScannerMode = 'enrollment' | 'attendance';
export type MockFlowState = string;

interface SharedMockScannerProps {
  mode: MockScannerMode;
  flowState: MockFlowState;
  open: boolean;
  adapter?: MockCameraAdapter;
  onClose: () => void;
  onRetryFlow?: () => void;
}

const defaultMockAdapter = createMockCameraAdapter();

function readableState(value: string): string {
  return value.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, (letter: string) => letter.toUpperCase());
}

export const SharedMockScanner: React.FC<SharedMockScannerProps> = ({
  mode,
  flowState,
  open,
  adapter = defaultMockAdapter,
  onClose,
  onRetryFlow,
}) => {
  const [devices, setDevices] = useState<MockCameraDevice[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [permission, setPermission] = useState<'idle' | 'checking' | 'granted' | 'denied' | 'unavailable'>('idle');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [retryKey, setRetryKey] = useState(0);
  const sessionRef = useRef<MockCameraStream | null>(null);
  const lifecycleRef = useRef(0);

  useEffect(() => {
    let active = true;
    const lifecycle = ++lifecycleRef.current;
    const initialize = async () => {
      if (!open) return;
      setLoading(true);
      setError('');
      setPermission('checking');
      try {
        const nextDevices = await adapter.listCameras();
        if (!active) return;
        setDevices(nextDevices);
        const nextDeviceId = nextDevices[0]?.deviceId || '';
        setSelectedDeviceId(nextDeviceId);
        if (!nextDeviceId) {
          setPermission('unavailable');
          setError('No synthetic camera is available in this prototype.');
          return;
        }

        const permissionResult = await adapter.requestPermission();
        if (!active) return;
        setPermission(permissionResult);
        if (permissionResult !== 'granted') {
          setError(permissionResult === 'denied'
            ? 'Mock camera permission was denied. Retry the simulated permission check.'
            : 'Mock camera preview is unavailable.');
          return;
        }

        const session = await adapter.open(nextDeviceId);
        if (!active || lifecycleRef.current !== lifecycle) {
          session.release();
          return;
        }
        sessionRef.current = session;
      } catch {
        if (active) {
          setPermission('unavailable');
          setError('The synthetic preview could not be initialized. Retry the mock adapter.');
        }
      } finally {
        if (active) setLoading(false);
      }
    };

    void initialize();
    return () => {
      active = false;
      lifecycleRef.current++;
      sessionRef.current?.release();
      sessionRef.current = null;
    };
  }, [adapter, mode, open, retryKey]);

  const selectMockCamera = async (deviceId: string) => {
    const lifecycle = ++lifecycleRef.current;
    setSelectedDeviceId(deviceId);
    sessionRef.current?.release();
    sessionRef.current = null;
    setLoading(true);
    setError('');
    try {
      const session = await adapter.open(deviceId);
      if (!open || lifecycleRef.current !== lifecycle) {
        session.release();
        return;
      }
      sessionRef.current = session;
    } catch {
      setError('The selected synthetic preview could not be opened. Retry the mock adapter.');
    } finally {
      setLoading(false);
    }
  };

  if (!open) return null;

  const successfulState = /RESULT$|SUCCESS|COMPLETED/.test(flowState);
  const title = mode === 'enrollment' ? 'Enrollment scanner prototype' : 'Attendance scanner prototype';

  return (
    <div className="mock-scanner-backdrop" role="presentation">
      <section className="mock-scanner-dialog" role="dialog" aria-modal="true" aria-labelledby="mock-scanner-title">
        <header className="mock-scanner-header">
          <div>
            <span className="mock-scanner-eyebrow">MOCK-ONLY · NO BIOMETRIC PROCESSING</span>
            <h2 id="mock-scanner-title">{title}</h2>
          </div>
          <button className="mock-scanner-icon-button" type="button" onClick={onClose} aria-label="Close prototype scanner"><X size={20} /></button>
        </header>

        <div className="mock-scanner-warning" role="note">
          <ShieldAlert size={18} aria-hidden="true" />
          <span>Synthetic preview only. This prototype does not capture images, verify identity, or mark attendance.</span>
        </div>

        <div className="mock-scanner-content">
          <div className="mock-scanner-preview-column">
            <div className={`mock-scanner-viewport ${successfulState ? 'is-success' : ''}`}>
              <div className="mock-scanner-alignment-ring" aria-hidden="true" />
              <div className="mock-scanner-preview-art" role="img" aria-label="Synthetic camera preview placeholder">
                <div className="mock-preview-head" />
                <div className="mock-preview-shoulders" />
                <span>SYNTHETIC PREVIEW</span>
              </div>
              {loading && <div className="mock-scanner-state"><RefreshCw className="mock-scanner-spin" size={18} /> Starting mock preview…</div>}
              {!loading && error && <div className="mock-scanner-state is-error" role="alert">{error}</div>}
              {!loading && !error && successfulState && <div className="mock-scanner-state is-success"><CheckCircle2 size={18} /> Mock state complete</div>}
            </div>
            <div className="mock-scanner-preview-caption">Mirrored UI preview · no device stream</div>
          </div>

          <div className="mock-scanner-controls">
            <label className="mock-scanner-label" htmlFor="mock-camera-select">Synthetic camera</label>
            <select id="mock-camera-select" value={selectedDeviceId} onChange={(event) => void selectMockCamera(event.target.value)} disabled={loading || devices.length === 0}>
              {devices.length === 0 ? <option value="">No mock camera available</option> : devices.map((device) => <option key={device.deviceId} value={device.deviceId}>{device.label}</option>)}
            </select>

            <div className="mock-scanner-permission" role="status">
              Permission state: <strong>{permission === 'checking' ? 'Checking mock state' : readableState(permission)}</strong>
            </div>
            <div className="mock-scanner-guidance">
              <Lightbulb size={17} aria-hidden="true" />
              <div>
                <strong>Prototype guidance</strong>
                <p>Center the sample placeholder in the ring and use even lighting. These visual cues do not assess an image.</p>
              </div>
            </div>

            <div className="mock-scanner-flow-state">
              <ClipboardCheck size={17} aria-hidden="true" />
              <span>Workflow state: <strong>{readableState(flowState)}</strong></span>
            </div>

            <div className="mock-scanner-actions">
              {error && <button type="button" className="mock-scanner-secondary" onClick={() => setRetryKey((value) => value + 1)}>Retry mock preview</button>}
              {onRetryFlow && <button type="button" className="mock-scanner-secondary" onClick={onRetryFlow}>Reset workflow demo</button>}
              <button type="button" className="mock-scanner-primary" onClick={onClose}>Close prototype</button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
