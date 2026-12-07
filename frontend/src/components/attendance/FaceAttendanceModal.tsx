import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle, Clock, ScanFace, X } from 'lucide-react';
import { safeApiFetch } from '../../utils/api';
import { attendanceMarkFeedback, normalizeClosedAttendanceSummary } from '../../utils/nccAttendanceUtils.mjs';
import { isLocalScannerReady, isLocalVolunteerUiEnabled, isLoopbackHost, localReadinessMessage } from '../../utils/localBiometricReadiness.mjs';

interface FaceAttendanceModalProps {
  session: {
    id: string;
    title: string;
    activity: string;
    targetPlatoon?: string | null;
    date: string | Date;
    expectedCount: number;
    presentCount: number;
    status: string;
  };
  token: string;
  onClose: () => void;
  onOpenScanner: () => void;
  onSessionUpdated: () => void;
  onSessionEnded: (sessionId: string) => void;
}

interface ManualRosterCadet {
  id: string;
  fullName: string;
  regimentalNumber: string;
  collegeRollNumber?: string | null;
  platoonName?: string | null;
  attendanceStatus: 'PRESENT' | 'MANUAL_PRESENT' | 'ABSENT' | 'EXCUSED' | 'PENDING' | 'PENDING_REVIEW' | null;
}

/**
 * The scanner shell remains available for session context, but does not open a
 * camera, load a face model, create descriptors, or call biometric endpoints.
 * Staff use the existing audited manual attendance endpoint until a real
 * recognition and PAD provider is separately cleared and integrated.
 */
export const FaceAttendanceModal: React.FC<FaceAttendanceModalProps> = ({
  session,
  onClose,
  onOpenScanner,
  onSessionUpdated,
  onSessionEnded,
}) => {
  const [cadets, setCadets] = useState<ManualRosterCadet[]>([]);
  const [loadingRoster, setLoadingRoster] = useState(true);
  const [rosterError, setRosterError] = useState('');
  const [search, setSearch] = useState('');
  const [markingCadetId, setMarkingCadetId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState('');
  const [presentCount, setPresentCount] = useState(session.presentCount || 0);
  const [endConfirmationOpen, setEndConfirmationOpen] = useState(false);
  const [endingSession, setEndingSession] = useState(false);
  const [sessionClosed, setSessionClosed] = useState(['CLOSED', 'ENDED'].includes(String(session.status).toUpperCase()));
  const [closedSummary, setClosedSummary] = useState<{ expected: number; present: number; absent: number; excused: number } | null>(null);
  const localDevelopmentUi = import.meta.env.DEV && isLoopbackHost(typeof window !== 'undefined' ? window.location.hostname : '');
  const localVolunteerMode = isLocalVolunteerUiEnabled({
    development: import.meta.env.DEV,
    flag: import.meta.env.VITE_LOCAL_BIOMETRIC_VOLUNTEER_MODE,
    hostname: typeof window !== 'undefined' ? window.location.hostname : '',
  });
  const [localReadiness, setLocalReadiness] = useState<{ reason: string; modelReady: boolean } | null>(null);
  const localScannerReady = isLocalScannerReady({ localMode: localVolunteerMode, readiness: localReadiness });
  const showBiometricAttention = !localDevelopmentUi || Boolean(localReadiness && !localScannerReady);

  useEffect(() => {
    const htmlOverflow = document.documentElement.style.overflow;
    const bodyOverflow = document.body.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
    return () => {
      document.documentElement.style.overflow = htmlOverflow;
      document.body.style.overflow = bodyOverflow;
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (localDevelopmentUi && !localVolunteerMode) {
      setLocalReadiness({ reason: 'FLAG_OFF', modelReady: false });
      return () => { active = false; };
    }
    if (!localDevelopmentUi) return () => { active = false; };
    void safeApiFetch('/api/biometric/policy')
      .then(({ ok, data }) => {
        if (!active) return;
        setLocalReadiness(ok && data?.success && data?.localReadiness
          ? data.localReadiness
          : { reason: 'BACKEND_UNAVAILABLE', modelReady: false });
      })
      .catch(() => {
        if (active) setLocalReadiness({ reason: 'BACKEND_UNAVAILABLE', modelReady: false });
      });
    return () => { active = false; };
  }, [localDevelopmentUi, localVolunteerMode]);

  useEffect(() => {
    let active = true;
    const loadRoster = async () => {
      setLoadingRoster(true);
      setRosterError('');
      try {
        const { ok, data } = await safeApiFetch(`/api/attendance/sessions/${session.id}/eligible-cadets`);
        if (!active) return;
        if (!ok || !data?.success || !Array.isArray(data.cadets)) {
          setRosterError(data?.message || 'Unable to load the authorized manual attendance roster.');
          return;
        }
        setCadets(data.cadets as ManualRosterCadet[]);
      } catch {
        if (active) setRosterError('Unable to load the authorized manual attendance roster.');
      } finally {
        if (active) setLoadingRoster(false);
      }
    };
    void loadRoster();
    return () => { active = false; };
  }, [session.id]);

  const filteredCadets = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return cadets;
    return cadets.filter((cadet) => [
      cadet.fullName,
      cadet.regimentalNumber,
      cadet.collegeRollNumber || '',
    ].some((value) => value.toLowerCase().includes(query)));
  }, [cadets, search]);

  const markPresent = async (cadet: ManualRosterCadet) => {
    if (sessionClosed || cadet.attendanceStatus === 'PRESENT' || cadet.attendanceStatus === 'MANUAL_PRESENT' || markingCadetId) return;
    setMarkingCadetId(cadet.id);
    setFeedback('');
    try {
      const correctionReason = cadet.attendanceStatus
        ? window.prompt('Enter the reason for correcting this attendance record (at least 8 characters):')?.trim()
        : undefined;
      if (cadet.attendanceStatus && (!correctionReason || correctionReason.length < 8)) {
        setFeedback('A correction reason of at least 8 characters is required. No change was saved.');
        return;
      }
      const { ok, status, data } = await safeApiFetch(`/api/attendance/sessions/${session.id}/mark`, {
        method: 'PATCH',
        body: JSON.stringify({ cadetId: cadet.id, status: 'PRESENT', correctionReason }),
      });
      if (ok && data?.success) {
        setCadets((current) => current.map((row) => row.id === cadet.id
          ? { ...row, attendanceStatus: 'PRESENT' }
          : row));
        setPresentCount((current) => current + 1);
        setFeedback(`${cadet.fullName} marked present manually.`);
        const [statsResult, rosterResult] = await Promise.all([
          safeApiFetch(`/api/attendance/sessions/${session.id}/live-stats`),
          safeApiFetch(`/api/attendance/sessions/${session.id}/eligible-cadets`),
        ]);
        if (statsResult.ok && statsResult.data?.stats) setPresentCount(Number(statsResult.data.stats.present) || 0);
        if (rosterResult.ok && Array.isArray(rosterResult.data?.cadets)) setCadets(rosterResult.data.cadets as ManualRosterCadet[]);
        onSessionUpdated();
      } else if (data?.code === 'ALREADY_MARKED' || data?.duplicate) {
        setCadets((current) => current.map((row) => row.id === cadet.id
          ? { ...row, attendanceStatus: 'PRESENT' }
          : row));
        setFeedback('This cadet is already recorded as present for the session.');
      } else {
        setFeedback(attendanceMarkFeedback({ status, data }));
      }
    } catch (error) {
      setFeedback(attendanceMarkFeedback({ data: { message: error instanceof Error ? error.message : undefined } }));
    } finally {
      setMarkingCadetId(null);
    }
  };

  const endSession = async () => {
    setEndingSession(true);
    setFeedback('');
    try {
      const { ok, data } = await safeApiFetch<any>(`/api/attendance/sessions/${session.id}/end`, { method: 'POST' });
      if (ok && data?.success) {
        const stats = {
          expected: loadingRoster ? (session.expectedCount || 0) : cadets.length,
          present: presentCount,
        };
        const finalSummary = normalizeClosedAttendanceSummary(data?.summary, stats);
        setClosedSummary({ ...finalSummary });
        setSessionClosed(true);
        setEndConfirmationOpen(false);
        setFeedback(`Attendance session ended. Present: ${finalSummary.present}, Excused: ${finalSummary.excused}, Absent: ${finalSummary.absent}.`);
        onSessionEnded(session.id);
      } else {
        setFeedback(data?.message || 'The attendance session could not be ended.');
      }
    } catch {
      setFeedback('The attendance session could not be ended. Check the connection and try again.');
    } finally {
      setEndingSession(false);
    }
  };

  const expectedCount = loadingRoster ? (session.expectedCount || 0) : cadets.length;

  return (
    <div
      role="presentation"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
      style={{ position: 'fixed', inset: 0, zIndex: 10000, display: 'grid', placeItems: 'center', padding: '1rem', overflow: 'hidden', background: 'rgba(5, 17, 31, 0.82)' }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="attendance-scanner-title"
        data-testid="manual-attendance-dialog"
        style={{ width: 'min(100%, 760px)', maxHeight: '92vh', minHeight: 0, overflow: 'hidden', padding: 0, display: 'flex', flexDirection: 'column', color: 'var(--color-background)', background: 'var(--navy-primary)', border: '1px solid var(--navy-border)', borderRadius: '14px', boxSizing: 'border-box' }}
      >
        <header data-testid="manual-attendance-header" style={{ flex: '0 0 auto', display: 'flex', justifyContent: 'space-between', gap: '1rem', alignItems: 'flex-start', padding: '1.25rem 1.25rem 0.75rem', borderBottom: '1px solid var(--navy-border)' }}>
          <div>
            <h2 id="attendance-scanner-title" style={{ margin: 0, color: 'var(--color-background)' }}>Attendance session</h2>
            <p style={{ margin: '0.35rem 0 0', color: 'var(--color-disabled)' }}>{session.title} · {session.activity}</p>
            <p style={{ margin: '0.25rem 0 0', color: 'var(--color-disabled)', fontSize: '0.82rem' }}>{session.targetPlatoon || 'Unit Contingent'} · {new Date(session.date).toLocaleDateString()}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close attendance session panel" className="btn-secondary btn-sm" style={{ flex: '0 0 auto', minWidth: 44, minHeight: 44, display: 'grid', placeItems: 'center' }}><X size={18} /></button>
        </header>

        <div data-testid="manual-attendance-scroll-body" style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', WebkitOverflowScrolling: 'touch', padding: '0.9rem 1.25rem 1rem', boxSizing: 'border-box' }}>
        {showBiometricAttention && <div role="status" style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start', margin: '0 0 1rem', padding: '0.85rem', border: '1px solid rgba(245, 158, 11, 0.5)', borderRadius: '8px', background: 'rgba(245, 158, 11, 0.1)' }}>
          <AlertTriangle size={20} aria-hidden="true" />
          <div>
            <strong>{localDevelopmentUi ? 'Local face scanner needs attention' : 'Biometric verification unavailable'}</strong>
            <div style={{ marginTop: '0.25rem', fontSize: '0.88rem' }}>
              {localDevelopmentUi
                ? localReadiness?.reason === 'READY'
                  ? 'The backend reports ready, but model readiness is incomplete. Check the local face-service health before scanning.'
                  : localReadiness ? localReadinessMessage(localReadiness.reason) : 'Checking the local backend and face-service readiness…'
                : 'Production biometric recognition is disabled pending formal provider clearance. Use the authorized manual attendance list.'}
              {' '}Manual attendance remains available.
            </div>
            {localVolunteerMode && localReadiness?.reason === 'READY' && !localScannerReady && <div role="alert">The backend reports READY without a ready local model. Face scanning remains unavailable.</div>}
          </div>
        </div>}

        {localScannerReady && !sessionClosed && (
          <button type="button" className="btn-primary" onClick={onOpenScanner} style={{ width: '100%', marginBottom: '0.8rem' }}>
            Open face scanner
          </button>
        )}

        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', padding: '0.5rem 0 1rem' }}>
          <div aria-hidden="true" style={{ width: 92, height: 92, flex: '0 0 92px', display: 'grid', placeItems: 'center', borderRadius: '50%', border: '2px dashed var(--color-gold)', color: 'var(--color-gold)' }}>
            <ScanFace size={40} strokeWidth={1.4} />
          </div>
          <div>
            <div style={{ fontWeight: 800 }}>MANUAL ATTENDANCE MODE</div>
            <div style={{ marginTop: '0.3rem', color: 'var(--color-disabled)', fontSize: '0.84rem' }}>Present: {presentCount} / {expectedCount} · Session {sessionClosed ? 'closed' : 'active'}</div>
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', marginBottom: '0.75rem' }}>
          <h3 style={{ margin: 0, fontSize: '1rem' }}>Audited manual parade check</h3>
          <input aria-label="Search eligible cadets" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search name or number" style={{ maxWidth: 260, width: '100%', padding: '0.55rem 0.7rem', borderRadius: 6, border: '1px solid var(--navy-border)' }} />
        </div>

        {loadingRoster && <p role="status"><Clock size={15} /> Loading authorized roster…</p>}
        {rosterError && <p role="alert" style={{ color: 'var(--color-error)' }}>{rosterError}</p>}
        {sessionClosed && <p role="status" data-testid="closed-session-message" style={{ margin: '0 0 0.75rem', padding: '0.65rem 0.8rem', borderRadius: 6, background: 'rgba(245, 158, 11, 0.12)', color: 'var(--color-warning, #b45309)', fontWeight: 700 }}>Session closed. Attendance can no longer be changed.</p>}
        {!loadingRoster && !rosterError && (
          <div style={{ display: 'grid', gap: '0.45rem' }}>
            {filteredCadets.map((cadet) => {
              const present = cadet.attendanceStatus === 'PRESENT' || cadet.attendanceStatus === 'MANUAL_PRESENT';
              const marking = markingCadetId === cadet.id;
              return (
                <div key={cadet.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', padding: '0.7rem', border: '1px solid var(--navy-border)', borderRadius: 7 }}>
                  <div>
                    <strong>{cadet.fullName}</strong>
                    <div style={{ marginTop: '0.15rem', color: 'var(--color-disabled)', fontSize: '0.8rem' }}>{cadet.regimentalNumber} · {cadet.platoonName || 'Platoon'}</div>
                  </div>
                  {present ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem', color: 'var(--color-success)' }}><CheckCircle size={16} /> PRESENT</span> : (
                    <button type="button" disabled={sessionClosed || marking} onClick={() => void markPresent(cadet)} className="btn-primary btn-sm">
                      {marking ? 'MARKING…' : 'MARK PRESENT'}
                    </button>
                  )}
                </div>
              );
            })}
            {filteredCadets.length === 0 && <p style={{ textAlign: 'center', color: 'var(--color-disabled)' }}>{cadets.length ? 'No cadets match this search.' : 'No eligible cadets found for this session.'}</p>}
          </div>
        )}

        {feedback && <p role="status" aria-live="polite" style={{ margin: '0.75rem 0 0' }}>{feedback}</p>}
        {closedSummary && (
          <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', marginTop: '0.65rem', fontSize: '0.84rem', color: 'var(--color-disabled)' }}>
            <span>Expected: <strong>{closedSummary.expected}</strong></span>
            <span>Present: <strong>{closedSummary.present}</strong></span>
            <span>Excused: <strong>{closedSummary.excused}</strong></span>
            <span>Absent: <strong>{closedSummary.absent}</strong></span>
          </div>
        )}
        </div>
        <footer data-testid="manual-attendance-footer" style={{ flex: '0 0 auto', display: 'flex', justifyContent: 'flex-end', gap: '0.6rem', marginTop: 0, padding: '0.8rem 1.25rem max(0.8rem, env(safe-area-inset-bottom))', borderTop: '1px solid var(--navy-border)', background: 'var(--navy-primary)' }}>
          {!sessionClosed && <button type="button" onClick={() => setEndConfirmationOpen(true)} className="btn-secondary btn-sm">End session</button>}
          <button type="button" onClick={onClose} className="btn-primary btn-sm">Close</button>
        </footer>

        {endConfirmationOpen && (
          <div role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setEndConfirmationOpen(false); }} style={{ position: 'fixed', inset: 0, zIndex: 1401, display: 'grid', placeItems: 'center', padding: '1rem', background: 'rgba(0, 0, 0, 0.65)' }}>
            <div role="alertdialog" aria-modal="true" aria-labelledby="end-session-title" style={{ maxWidth: 420, padding: '1.25rem', color: 'var(--navy-primary)', background: 'var(--white-pure)', borderRadius: 10 }}>
              <h3 id="end-session-title">End this attendance session?</h3>
              <p>Ending the session finalizes its attendance using the existing backend workflow.</p>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
                <button type="button" disabled={endingSession} onClick={() => setEndConfirmationOpen(false)} className="btn-secondary btn-sm">Cancel</button>
                <button type="button" disabled={endingSession} onClick={() => void endSession()} className="btn-primary btn-sm">{endingSession ? 'ENDING…' : 'Confirm end'}</button>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
