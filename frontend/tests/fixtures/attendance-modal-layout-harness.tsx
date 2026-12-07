import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/styles/index.css';
import { FaceAttendanceModal } from '../../src/components/attendance/FaceAttendanceModal';
import { AttendanceSessionActions } from '../../src/components/attendance/AttendanceSessionActions';

const query = new URLSearchParams(window.location.search);
const sessionStatus = query.has('ended') ? 'ENDED' : 'CLOSED';
const closedScenario = query.has('closed') || query.has('ended');
const actionsScenario = query.has('closed-actions') || query.has('ended-actions');
const session = {
  id: 'synthetic-layout-session',
  title: 'Synthetic layout session',
  activity: 'Training',
  targetPlatoon: 'Alpha',
  date: '2026-12-07',
  expectedCount: 24,
  presentCount: 5,
  status: closedScenario ? sessionStatus : 'ACTIVE',
};

function Harness() {
  const [closeCount, setCloseCount] = React.useState(0);
  const [showDialog, setShowDialog] = React.useState(true);
  const [endedReport, setEndedReport] = React.useState(false);
  const [startCount, setStartCount] = React.useState(0);
  const [rosterCount, setRosterCount] = React.useState(0);
  const [reportCount, setReportCount] = React.useState(0);
  if (actionsScenario) {
    return (
      <>
        <output data-testid="start-count">{startCount}</output>
        <output data-testid="roster-count">{rosterCount}</output>
        <output data-testid="report-count">{reportCount}</output>
        <AttendanceSessionActions
          selectedSession={{ id: session.id, status: sessionStatus }}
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
  return (
    <>
      <div data-testid="close-count" aria-live="polite" style={{ position: 'fixed', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)' }}>{closeCount}</div>
      {endedReport && <div data-testid="ended-session-report">Closed session report</div>}
      {showDialog && <FaceAttendanceModal
        session={session}
        token="synthetic-layout-token"
        onClose={() => { setCloseCount((count) => count + 1); setShowDialog(false); }}
        onOpenScanner={() => undefined}
        onSessionUpdated={() => undefined}
        onSessionEnded={() => { setShowDialog(false); setEndedReport(true); }}
      />}
    </>
  );
}

createRoot(document.getElementById('root')!).render(<Harness />);
