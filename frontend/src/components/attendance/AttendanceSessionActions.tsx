import React from 'react';
import { CheckCircle, Download, FileText, Plus, RefreshCw, Shield } from 'lucide-react';

interface AttendanceSessionActionsProps {
  selectedSession?: { id: string; status: string } | null;
  onStartAttendance: () => void;
  onOpenRoster: () => void;
  onOpenAttendanceStation: () => void;
  onViewReport: () => void;
  onImport: () => void;
  onRefresh: () => void;
  showAttendanceStation?: boolean;
}

export const AttendanceSessionActions: React.FC<AttendanceSessionActionsProps> = ({
  selectedSession,
  onStartAttendance,
  onOpenRoster,
  onOpenAttendanceStation,
  onViewReport,
  onImport,
  onRefresh,
  showAttendanceStation = true,
}) => {
  const sessionClosed = ['CLOSED', 'ENDED'].includes(String(selectedSession?.status || '').toUpperCase());

  return (
    <div data-testid="attendance-session-actions" style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
      {(!selectedSession || !sessionClosed) && (
        <button type="button" onClick={onStartAttendance} className="btn-primary btn-sm" style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
          <Plus size={14} /> <span>START ATTENDANCE</span>
        </button>
      )}
      {selectedSession && (
        <>
          <button type="button" onClick={onOpenRoster} className="btn-secondary btn-sm" style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', border: '1px solid var(--navy-primary)', color: 'var(--navy-primary)' }}>
            <CheckCircle size={14} /> <span>{sessionClosed ? 'VIEW SESSION ROSTER' : 'OPEN MANUAL ATTENDANCE'}</span>
          </button>
          {sessionClosed ? (
            <div role="status" data-testid="closed-session-start-notice" style={{ flexBasis: '100%', display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap', color: 'var(--navy-text-muted)' }}>
              <span>{showAttendanceStation
                ? 'Session ended. Start a new attendance to scan again'
                : 'Session ended. Start a new manual attendance session'}</span>
              <button type="button" onClick={onStartAttendance} className="btn-primary btn-sm">START ATTENDANCE</button>
            </div>
          ) : showAttendanceStation ? (
            <button type="button" onClick={onOpenAttendanceStation} className="btn-primary btn-sm" style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
              <Shield size={14} /> <span>ATTENDANCE STATION</span>
            </button>
          ) : null}
          <button type="button" onClick={onViewReport} className="btn-secondary btn-sm" style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
            <FileText size={14} /> <span>VIEW REPORT</span>
          </button>
        </>
      )}
      <button type="button" onClick={onImport} className="btn-secondary btn-sm" style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
        <Download size={14} /> <span>IMPORT GOOGLE SHEETS / CSV</span>
      </button>
      <button type="button" onClick={onRefresh} className="btn-secondary btn-sm" style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
        <RefreshCw size={14} /> <span>REFRESH</span>
      </button>
    </div>
  );
};
