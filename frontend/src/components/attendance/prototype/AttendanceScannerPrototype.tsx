import React, { useState } from 'react';
import { createMockCameraAdapter, type MockCameraAdapter } from './mockCameraAdapter.mjs';
import { SharedMockScanner } from './SharedMockScanner';

export type AttendancePrototypeState =
  | 'ACCOUNT_IDENTIFICATION'
  | 'LIVE_VERIFICATION'
  | 'PAD_RESULT_MOCK'
  | 'ONE_TO_ONE_RESULT'
  | 'ATTENDANCE_RESULT';

interface AttendanceScannerPrototypeProps {
  adapter?: MockCameraAdapter;
  onClose?: () => void;
}

const stateOrder: AttendancePrototypeState[] = [
  'ACCOUNT_IDENTIFICATION',
  'LIVE_VERIFICATION',
  'PAD_RESULT_MOCK',
  'ONE_TO_ONE_RESULT',
  'ATTENDANCE_RESULT',
];
const defaultAttendanceAdapter = createMockCameraAdapter();

const labels: Record<AttendancePrototypeState, string> = {
  ACCOUNT_IDENTIFICATION: 'Identification placeholder: TEST-CADET-001. No account lookup occurs.',
  LIVE_VERIFICATION: 'Verification is a workflow placeholder. No face comparison occurs.',
  PAD_RESULT_MOCK: 'Mock PAD state only. No approved liveness result is available or asserted.',
  ONE_TO_ONE_RESULT: 'Mock one-to-one result only. No biometric match is performed.',
  ATTENDANCE_RESULT: 'Mock attendance result only. No attendance record is created or changed.',
};

export const AttendanceScannerPrototype: React.FC<AttendanceScannerPrototypeProps> = ({
  adapter = defaultAttendanceAdapter,
  onClose,
}) => {
  const [state, setState] = useState<AttendancePrototypeState>('ACCOUNT_IDENTIFICATION');
  const [open, setOpen] = useState(true);
  const advance = () => setState((current) => stateOrder[Math.min(stateOrder.indexOf(current) + 1, stateOrder.length - 1)]);
  const reset = () => setState('ACCOUNT_IDENTIFICATION');
  const close = () => { setOpen(false); onClose?.(); };

  return (
    <>
      {!open && <button type="button" onClick={() => setOpen(true)}>Reopen attendance prototype</button>}
      <section aria-label="Attendance workflow prototype" className="institutional-card">
        <h2>Attendance workflow prototype</h2>
        <p>{labels[state]}</p>
        <p role="note">Mock only. This isolated prototype cannot verify a cadet, run PAD, or mark attendance. The existing manual attendance roster remains the supported workflow.</p>
        <button type="button" className="btn-primary btn-sm" onClick={advance} disabled={state === 'ATTENDANCE_RESULT'}>
          {state === 'ACCOUNT_IDENTIFICATION' ? 'Simulate account identification' : state === 'LIVE_VERIFICATION' ? 'Show mock verification state' : state === 'PAD_RESULT_MOCK' ? 'Show mock PAD state' : state === 'ONE_TO_ONE_RESULT' ? 'Show mock attendance result' : 'Attendance demo complete'}
        </button>
        <button type="button" className="btn-secondary btn-sm" onClick={reset}>Reset demo state</button>
      </section>
      <SharedMockScanner mode="attendance" flowState={state} open={open} adapter={adapter} onClose={close} onRetryFlow={reset} />
    </>
  );
};
