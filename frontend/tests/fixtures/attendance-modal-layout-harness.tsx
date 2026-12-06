import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/styles/index.css';
import { FaceAttendanceModal } from '../../src/components/attendance/FaceAttendanceModal';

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
  const [closeCount, setCloseCount] = React.useState(0);
  return (
    <>
      <div data-testid="close-count" aria-live="polite" style={{ position: 'fixed', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)' }}>{closeCount}</div>
      <FaceAttendanceModal
        session={session}
        token="synthetic-layout-token"
        onClose={() => setCloseCount((count) => count + 1)}
        onOpenScanner={() => undefined}
        onSessionUpdated={() => undefined}
      />
    </>
  );
}

createRoot(document.getElementById('root')!).render(<Harness />);
