import React from 'react';
import { createRoot } from 'react-dom/client';
import { CircularFaceScanner } from '../../src/components/attendance/CircularFaceScanner';
import { FaceAttendanceModal } from '../../src/components/attendance/FaceAttendanceModal';
import '../../src/styles/index.css';

const session = {
  id: 'synthetic-layout-session',
  title: 'Synthetic layout session',
  activity: 'Training',
  targetPlatoon: 'Alpha',
  date: '2026-12-07',
  expectedCount: 24,
  presentCount: 5,
  status: 'ACTIVE',
};

function Harness() {
  const scannerMode = new URLSearchParams(window.location.search).has('scanner');
  const [closeCount, setCloseCount] = React.useState(0);
  const onClose = () => setCloseCount((count) => count + 1);
  return (
    <>
      <div data-testid="close-count" aria-live="polite" style={{ position: 'fixed', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)' }}>{closeCount}</div>
      {scannerMode
        ? <CircularFaceScanner session={session} onClose={onClose} onSessionUpdated={() => undefined} />
        : <FaceAttendanceModal session={session} token="synthetic-layout-token" onClose={onClose} onSessionUpdated={() => undefined} />}
    </>
  );
}

createRoot(document.getElementById('root')!).render(<Harness />);
