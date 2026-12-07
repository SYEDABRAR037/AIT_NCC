import React from 'react';
import { createRoot } from 'react-dom/client';
import { CircularFaceScanner } from '../../src/components/attendance/CircularFaceScanner';
import { FaceAttendanceModal } from '../../src/components/attendance/FaceAttendanceModal';
import { AttendanceSessionActions } from '../../src/components/attendance/AttendanceSessionActions';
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
  const closedActionsMode = new URLSearchParams(window.location.search).has('closed-actions');
  const sessionParams = new URLSearchParams(window.location.search);
  const roleActions = sessionParams.get('role-actions');
  const [closeCount, setCloseCount] = React.useState(0);
  const [dialogOpen, setDialogOpen] = React.useState(true);
  const [reportOpen, setReportOpen] = React.useState(false);
  const [startCount, setStartCount] = React.useState(0);
  const [rosterCount, setRosterCount] = React.useState(0);
  const [reportCount, setReportCount] = React.useState(0);
  const onClose = () => setCloseCount((count) => count + 1);
  if (closedActionsMode || roleActions) {
    return (
      <>
        <output data-testid="start-count" style={{ position: 'fixed', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)' }}>{startCount}</output>
        <output data-testid="roster-count" style={{ position: 'fixed', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)' }}>{rosterCount}</output>
        <output data-testid="report-count" style={{ position: 'fixed', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)' }}>{reportCount}</output>
        <AttendanceSessionActions
          selectedSession={{ id: session.id, status: roleActions ? 'ACTIVE' : 'CLOSED' }}
          showAttendanceStation={roleActions !== 'DRILL_INSTRUCTOR'}
          onStartAttendance={() => setStartCount((count) => count + 1)}
          onOpenRoster={() => setRosterCount((count) => count + 1)}
          onOpenAttendanceStation={() => undefined}
          onViewReport={() => setReportCount((count) => count + 1)}
          onImport={() => undefined}
          onRefresh={() => undefined}
        />
      </>
    );
  }
  const activeSession = {
    ...session,
    status: sessionParams.has('closed') ? 'CLOSED' : sessionParams.has('ended') ? 'ENDED' : session.status,
  };
  return (
    <>
      <div data-testid="close-count" aria-live="polite" style={{ position: 'fixed', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)' }}>{closeCount}</div>
      {reportOpen && <div data-testid="ended-session-report">Closed session report</div>}
      {scannerMode
        ? <CircularFaceScanner session={session} onClose={onClose} onSessionUpdated={() => undefined} />
        : dialogOpen && <FaceAttendanceModal
          session={activeSession}
          token="synthetic-layout-token"
          onClose={onClose}
          onSessionUpdated={() => undefined}
          onSessionEnded={() => { setDialogOpen(false); setReportOpen(true); }}
        />}
    </>
  );
}

createRoot(document.getElementById('root')!).render(<Harness />);
