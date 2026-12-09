import React, { useState } from 'react';
import { createMockCameraAdapter, type MockCameraAdapter } from './mockCameraAdapter.mjs';
import { SharedMockScanner } from './SharedMockScanner';

export type EnrollmentPrototypeState =
  | 'SUBJECT_BOUND_CONSENT'
  | 'GUIDED_SAMPLE_CAPTURE'
  | 'SERVER_VALIDATION'
  | 'QUALITY_CHECK'
  | 'ENROLLMENT_RESULT';

interface EnrollmentScannerPrototypeProps {
  adapter?: MockCameraAdapter;
  onClose?: () => void;
}

const stateOrder: EnrollmentPrototypeState[] = [
  'SUBJECT_BOUND_CONSENT',
  'GUIDED_SAMPLE_CAPTURE',
  'SERVER_VALIDATION',
  'QUALITY_CHECK',
  'ENROLLMENT_RESULT',
];
const defaultEnrollmentAdapter = createMockCameraAdapter();

const labels: Record<EnrollmentPrototypeState, string> = {
  SUBJECT_BOUND_CONSENT: 'Consent state is bound to synthetic subject TEST-SUBJECT-001.',
  GUIDED_SAMPLE_CAPTURE: 'Multiple-sample capture state: synthetic samples only. No image or biometric sample is created.',
  SERVER_VALIDATION: 'Mock server-validation response only. No backend request is sent.',
  QUALITY_CHECK: 'Mock quality-check state only. No score or image analysis is produced.',
  ENROLLMENT_RESULT: 'Synthetic enrollment result only. No template is generated or stored.',
};

export const EnrollmentScannerPrototype: React.FC<EnrollmentScannerPrototypeProps> = ({
  adapter = defaultEnrollmentAdapter,
  onClose,
}) => {
  const [state, setState] = useState<EnrollmentPrototypeState>('SUBJECT_BOUND_CONSENT');
  const [open, setOpen] = useState(true);
  const advance = () => setState((current) => stateOrder[Math.min(stateOrder.indexOf(current) + 1, stateOrder.length - 1)]);
  const reset = () => setState('SUBJECT_BOUND_CONSENT');
  const close = () => { setOpen(false); onClose?.(); };

  return (
    <>
      {!open && <button type="button" onClick={() => setOpen(true)}>Reopen enrollment prototype</button>}
      <section aria-label="Enrollment workflow prototype" className="institutional-card">
        <h2>Enrollment workflow prototype</h2>
        <p>{labels[state]}</p>
        <p role="note">All consent and capture states here are synthetic demonstrations, not real consent collection or biometric enrollment.</p>
        <button type="button" className="btn-primary btn-sm" onClick={advance} disabled={state === 'ENROLLMENT_RESULT'}>
          {state === 'SUBJECT_BOUND_CONSENT' ? 'Simulate consent-ready state' : state === 'GUIDED_SAMPLE_CAPTURE' ? 'Simulate guided sample set' : state === 'SERVER_VALIDATION' ? 'Show mock validation response' : state === 'QUALITY_CHECK' ? 'Show mock quality state' : 'Enrollment demo complete'}
        </button>
        <button type="button" className="btn-secondary btn-sm" onClick={reset}>Reset demo state</button>
      </section>
      <SharedMockScanner mode="enrollment" flowState={state} open={open} adapter={adapter} onClose={close} onRetryFlow={reset} />
    </>
  );
};
