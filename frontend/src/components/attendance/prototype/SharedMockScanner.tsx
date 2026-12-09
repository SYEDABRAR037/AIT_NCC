import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, ClipboardCheck, Lightbulb, RefreshCw, ShieldAlert, X } from 'lucide-react';
import { createMockCameraAdapter, type MockCameraAdapter, type MockCameraDevice } from './mockCameraAdapter.mjs';
import { MockCameraLifecycle, type MockCameraLifecycleSnapshot } from './mockCameraLifecycle.mjs';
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

const initialScannerSnapshot: MockCameraLifecycleSnapshot = {
  devices: [],
  selectedDeviceId: '',
  selectedDeviceLabel: '',
  permission: 'idle',
  loading: false,
  error: '',
  previewFrame: null,
  previewFrameIndex: 0,
};

function readableState(value: string): string {
  return value.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, (letter: string) => letter.toUpperCase());
}

function SyntheticPreviewFrame({ frame, frameIndex, deviceId, label }: {
  frame: string;
  frameIndex: number;
  deviceId: string;
  label: string;
}) {
  const cameraNumber = Number(deviceId.match(/(\d+)$/)?.[1] || 1);
  const palette = (frameIndex + cameraNumber - 1) % 2 === 0
    ? { sky: '#0e7774', glow: '#59d8c9', uniform: '#b5f1e8', accent: '#f6d47b' }
    : { sky: '#315d82', glow: '#8ad4e8', uniform: '#d4eff3', accent: '#f2a68a' };
  const faceX = cameraNumber % 2 === 0 ? 166 : 154;

  return (
    <div
      className="mock-scanner-preview-art"
      role="img"
      aria-label={`Synthetic preview frame ${frameIndex + 1} from ${label}`}
      data-frame={frame}
      data-camera-id={deviceId}
    >
      <svg viewBox="0 0 320 320" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <defs>
          <linearGradient id="mock-preview-sky" x1="0" x2="1" y1="0" y2="1">
            <stop offset="0" stopColor={palette.glow} />
            <stop offset="1" stopColor={palette.sky} />
          </linearGradient>
          <linearGradient id="mock-preview-uniform" x1="0" x2="1" y1="0" y2="1">
            <stop offset="0" stopColor={palette.uniform} />
            <stop offset="1" stopColor={palette.sky} />
          </linearGradient>
        </defs>
        <rect width="320" height="320" fill="url(#mock-preview-sky)" />
        <circle cx={cameraNumber % 2 === 0 ? 48 : 270} cy="58" r="34" fill={palette.accent} opacity=".42" />
        <path d="M0 242 Q70 195 132 239 T320 225 V320 H0Z" fill="#003d46" opacity=".56" />
        <path d={`M${faceX - 54} 320 Q${faceX - 42} 212 ${faceX} 210 Q${faceX + 54} 212 ${faceX + 66} 320Z`} fill="url(#mock-preview-uniform)" />
        <ellipse cx={faceX} cy="142" rx="48" ry="61" fill="#d99572" />
        <path d={`M${faceX - 49} 137 Q${faceX - 45} 68 ${faceX} 75 Q${faceX + 49} 72 ${faceX + 50} 137 Q${faceX + 24} 112 ${faceX - 49} 137Z`} fill="#18383c" />
        <path d={`M${faceX - 13} 190 Q${faceX} 201 ${faceX + 14} 190`} fill="none" stroke="#8b4e45" strokeWidth="4" strokeLinecap="round" />
        <circle cx={faceX - 16} cy="145" r="3" fill="#203a3a" />
        <circle cx={faceX + 16} cy="145" r="3" fill="#203a3a" />
        <path d={`M${faceX - 20} 221 L${faceX} 258 L${faceX + 19} 221`} fill={palette.accent} opacity=".92" />
        <text x="160" y="294" textAnchor="middle" fill="#effffc" fontSize="11" fontWeight="700" letterSpacing="2">SYNTHETIC · NO CAPTURE</text>
      </svg>
    </div>
  );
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
  const [snapshot, setSnapshot] = useState<MockCameraLifecycleSnapshot>(initialScannerSnapshot);
  const lifecycleRef = useRef<MockCameraLifecycle | null>(null);
  const modeRef = useRef(mode);
  modeRef.current = mode;

  const { selectedDeviceId, selectedDeviceLabel, permission, loading, error, previewFrame, previewFrameIndex } = snapshot;

  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    const lifecycle = new MockCameraLifecycle(adapter, (next) => {
      if (!active) return;
      setDevices(next.devices);
      setSnapshot(next);
    });
    lifecycleRef.current = lifecycle;
    void lifecycle.start(modeRef.current);
    return () => {
      active = false;
      if (lifecycleRef.current === lifecycle) lifecycleRef.current = null;
      lifecycle.dispose();
    };
  }, [adapter, open]);

  useEffect(() => {
    if (open) void lifecycleRef.current?.setMode(mode);
  }, [mode, open]);

  const closeScanner = () => {
    lifecycleRef.current?.stop();
    onClose();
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
          <button className="mock-scanner-icon-button" type="button" onClick={closeScanner} aria-label="Close prototype scanner"><X size={20} /></button>
        </header>

        <div className="mock-scanner-warning" role="note">
          <ShieldAlert size={18} aria-hidden="true" />
          <span>Synthetic preview only. This prototype does not capture images, verify identity, or mark attendance.</span>
        </div>

        <div className="mock-scanner-content">
          <div className="mock-scanner-preview-column">
            <div className={`mock-scanner-viewport ${successfulState ? 'is-success' : ''}`}>
              <div className="mock-scanner-alignment-ring" aria-hidden="true" />
              {previewFrame && selectedDeviceId && <SyntheticPreviewFrame frame={previewFrame} frameIndex={previewFrameIndex} deviceId={selectedDeviceId} label={selectedDeviceLabel} />}
              {loading && <div className="mock-scanner-state"><RefreshCw className="mock-scanner-spin" size={18} /> Starting mock preview…</div>}
              {!loading && error && <div className="mock-scanner-state is-error" role="alert">{error}</div>}
              {!loading && !error && successfulState && <div className="mock-scanner-state is-success"><CheckCircle2 size={18} /> Mock state complete</div>}
            </div>
            <div className="mock-scanner-preview-caption">
              <span>{previewFrame ? `Synthetic frame ${previewFrameIndex + 1} · ${selectedDeviceLabel}` : 'Local synthetic preview · no device stream'}</span>
              {previewFrame && <button type="button" className="mock-scanner-frame-button" onClick={() => lifecycleRef.current?.nextFrame()}>Next synthetic frame</button>}
            </div>
          </div>

          <div className="mock-scanner-controls">
            <label className="mock-scanner-label" htmlFor="mock-camera-select">Synthetic camera</label>
            <select id="mock-camera-select" value={selectedDeviceId} onChange={(event) => void lifecycleRef.current?.selectCamera(event.target.value)} disabled={loading || devices.length === 0}>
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
              {error && <button type="button" className="mock-scanner-secondary" onClick={() => void lifecycleRef.current?.retry()}>Retry mock preview</button>}
              {onRetryFlow && <button type="button" className="mock-scanner-secondary" onClick={onRetryFlow}>Reset workflow demo</button>}
              <button type="button" className="mock-scanner-primary" onClick={closeScanner}>Close prototype</button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
