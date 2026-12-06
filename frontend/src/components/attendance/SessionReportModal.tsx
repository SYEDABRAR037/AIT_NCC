import React, { useCallback, useEffect, useState } from 'react';
import { Download, FileSpreadsheet, Printer, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { safeApiFetch } from '../../utils/api';
import { buildSafeCsv, buildSafeExcelHtml } from '../../utils/reportExportSafety.mjs';
import './SessionReportModal.css';

interface ReportCadetRow {
  cadetId: string;
  fullName: string;
  regimentalNumber: string;
  collegeRollNumber: string | null;
  platoonName: string;
  category: string;
  categoryLabel: string;
  cadetCategory: 'SW' | 'SD' | null;
  cadetCategoryLabel: string;
  status: string;
  verificationMethod: string | null;
  attendanceTime: string | null;
  correctionReason: string | null;
}

interface SessionReportModalProps {
  sessionId: string;
  onClose: () => void;
  onCorrected?: () => void;
}

export const SessionReportModal: React.FC<SessionReportModalProps> = ({ sessionId, onClose, onCorrected }) => {
  const [report, setReport] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeListTab, setActiveListTab] = useState<'ALL' | 'HIS_SWS' | 'HER_SWS' | 'UNASSIGNED' | 'PLATOON' | 'CORRECTIONS'>('ALL');
  const [correctingCadet, setCorrectingCadet] = useState<ReportCadetRow | null>(null);
  const [correctionStatus, setCorrectionStatus] = useState<'MANUAL_PRESENT' | 'ABSENT' | 'EXCUSED' | 'PENDING_REVIEW'>('MANUAL_PRESENT');
  const [correctionReason, setCorrectionReason] = useState('');
  const [submittingCorrection, setSubmittingCorrection] = useState(false);

  const loadReport = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await safeApiFetch(`/api/attendance/sessions/${sessionId}/report`);
      if (!res.ok || !res.data?.success) {
        setError(res.data?.message || 'Unable to load attendance report.');
        return;
      }
      setReport(res.data);
    } catch {
      setError('Failed to load attendance report.');
    } finally {
      setLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  const exportCsv = () => {
    if (!report?.cadetRows) return;
    const headers = ['Cadet Name', 'Cadet ID', 'Platoon', 'SWS Category', 'NCC Division', 'Status', 'Attendance Time', 'Verification Method', 'Correction Reason'];
    const rows = (report.cadetRows as ReportCadetRow[]).map((r) => [
      r.fullName,
      r.regimentalNumber,
      r.platoonName,
      r.categoryLabel,
      r.cadetCategoryLabel,
      r.status,
      r.attendanceTime ? new Date(r.attendanceTime).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '',
      r.verificationMethod || '',
      r.correctionReason || '',
    ]);
    const csv = buildSafeCsv(headers, rows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `ncc-attendance-report-${sessionId.slice(0, 8)}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  };

  const exportExcel = () => {
    if (!report?.cadetRows) return;
    const headers = ['Cadet Name', 'Cadet ID', 'Platoon', 'SWS Category', 'NCC Division', 'Status', 'Attendance Time', 'Verification Method'];
    const rows = (report.cadetRows as ReportCadetRow[]).map((r) => [
      r.fullName,
      r.regimentalNumber,
      r.platoonName,
      r.categoryLabel,
      r.cadetCategoryLabel,
      r.status,
      r.attendanceTime ? new Date(r.attendanceTime).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '',
      r.verificationMethod || '',
    ]);
    const html = buildSafeExcelHtml(report?.session?.title || 'Attendance Report', headers, rows);
    const blob = new Blob([html], { type: 'application/vnd.ms-excel;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `ncc-attendance-report-${sessionId.slice(0, 8)}.xls`;
    link.click();
    URL.revokeObjectURL(link.href);
  };

  const handleSubmitCorrection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!correctingCadet) return;
    setSubmittingCorrection(true);
    try {
      const res = await safeApiFetch(`/api/attendance/sessions/${sessionId}/correct`, {
        method: 'POST',
        body: JSON.stringify({
          cadetId: correctingCadet.cadetId,
          status: correctionStatus,
          reason: correctionReason,
        }),
      });
      if (!res.ok || !res.data?.success) {
        alert(res.data?.message || 'Unable to save attendance correction.');
        return;
      }
      setCorrectingCadet(null);
      setCorrectionReason('');
      await loadReport();
      onCorrected?.();
    } finally {
      setSubmittingCorrection(false);
    }
  };

  const visibleRows: ReportCadetRow[] = !report
    ? []
    : activeListTab === 'HIS_SWS'
      ? report.hisSws?.cadets || []
      : activeListTab === 'HER_SWS'
        ? report.herSws?.cadets || []
        : activeListTab === 'UNASSIGNED'
          ? report.unassigned?.cadets || []
          : report.cadetRows || [];

  return (
    <div
      className="modal-backdrop"
      style={{ position: 'fixed', inset: 0, zIndex: 9600, background: 'rgba(7, 20, 39, 0.78)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem', overflowY: 'auto' }}
    >
      <div
        className="institutional-card ncc-print-report-root"
        style={{ width: '100%', maxWidth: '1040px', maxHeight: '92vh', overflowY: 'auto', padding: '1.5rem', background: 'var(--white-pure)' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', borderBottom: '1px solid var(--white-border)', paddingBottom: '0.85rem', marginBottom: '1.2rem' }}>
          <div>
            <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--navy-text-muted)' }}>OFFICIAL PARADE ATTENDANCE REPORT</div>
            <h2 style={{ margin: '0.15rem 0 0', fontSize: '1.3rem', color: 'var(--navy-primary)' }}>
              {report?.session?.title || 'Attendance Session Report'}
            </h2>
            {report?.session && (
              <div style={{ fontSize: '0.82rem', color: 'var(--navy-text-muted)' }}>
                {new Date(report.session.date).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })} · {report.session.targetPlatoon || 'Unit Contingent'} · {report.session.status}
              </div>
            )}
          </div>
          <div className="ncc-print-hide" style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
            <button type="button" onClick={exportCsv} className="btn-secondary btn-sm" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
              <Download size={14} /> CSV
            </button>
            <button type="button" onClick={exportExcel} className="btn-secondary btn-sm" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
              <FileSpreadsheet size={14} /> Excel
            </button>
            <button type="button" onClick={() => window.print()} className="btn-primary btn-sm" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
              <Printer size={14} /> Print / PDF
            </button>
            <button type="button" onClick={loadReport} className="btn-secondary btn-sm" aria-label="Refresh report">
              <RefreshCw size={14} />
            </button>
            <button type="button" onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--navy-text-muted)' }} aria-label="Close report">
              <X size={20} />
            </button>
          </div>
        </div>

        {loading ? (
          <div style={{ padding: '2.5rem', textAlign: 'center', color: 'var(--navy-text-muted)' }}>Calculating report metrics...</div>
        ) : error ? (
          <div style={{ padding: '1.5rem', background: 'var(--color-error-soft)', color: 'var(--color-error)', borderRadius: '8px' }}>{error}</div>
        ) : report && (
          <>
            <div className="grid-4" style={{ marginBottom: '1.25rem' }}>
              <div className="institutional-card" style={{ borderLeft: '4px solid var(--navy-primary)' }}>
                <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--navy-text-muted)' }}>EXPECTED (ROSTER {report.totals.totalRoster})</div>
                <div style={{ fontSize: '1.75rem', fontWeight: 800, color: 'var(--navy-primary)' }}>{report.totals.eligible}</div>
              </div>
              <div className="institutional-card" style={{ borderLeft: '4px solid var(--color-success)' }}>
                <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--navy-text-muted)' }}>PRESENT (INCL. MANUAL {report.totals.manualPresent ?? 0})</div>
                <div style={{ fontSize: '1.75rem', fontWeight: 800, color: 'var(--color-success)' }}>{report.totals.totalPresent}</div>
              </div>
              <div className="institutional-card" style={{ borderLeft: '4px solid var(--color-error)' }}>
                <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--navy-text-muted)' }}>ABSENT / EXCUSED</div>
                <div style={{ fontSize: '1.75rem', fontWeight: 800, color: 'var(--color-error)' }}>
                  {report.totals.totalAbsent} / {report.totals.totalExcused}
                </div>
              </div>
              <div className="institutional-card" style={{ borderLeft: '4px solid var(--color-accent)' }}>
                <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--navy-text-muted)' }}>ATTENDANCE %</div>
                <div style={{ fontSize: '1.75rem', fontWeight: 800, color: 'var(--color-accent)' }}>{report.totals.attendancePercentage}%</div>
              </div>
            </div>

            <section aria-label="Senior Wing and Senior Division totals" className="grid-4" style={{ marginBottom: '1.25rem' }}>
              <div className="institutional-card">
                <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--navy-text-muted)' }}>SENIOR WING PRESENT</div>
                <div style={{ fontSize: '1.4rem', fontWeight: 800, color: 'var(--navy-primary)' }}>{report.swSd?.seniorWing?.present ?? 0}</div>
              </div>
              <div className="institutional-card">
                <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--navy-text-muted)' }}>SENIOR DIVISION PRESENT</div>
                <div style={{ fontSize: '1.4rem', fontWeight: 800, color: 'var(--navy-primary)' }}>{report.swSd?.seniorDivision?.present ?? 0}</div>
              </div>
              <div className="institutional-card">
                <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--navy-text-muted)' }}>UNCLASSIFIED ROSTER / PRESENT</div>
                <div style={{ fontSize: '1.4rem', fontWeight: 800, color: report.swSd?.complete ? 'var(--color-success)' : 'var(--color-error)' }}>{report.swSd?.unclassified ?? report.totals.totalRoster} / {report.swSd?.unclassifiedPresent ?? 0}</div>
              </div>
              <div role="status" className="institutional-card" style={{ color: report.swSd?.complete ? 'var(--color-success)' : 'var(--color-error)' }}>
                {report.swSd?.complete ? 'SW/SD totals cover the full roster.' : 'SW/SD totals are partial until every cadet has an administrator-verified classification.'}
              </div>
            </section>

            <div className="ncc-print-hide" style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
              {[
                { key: 'ALL', label: `All Cadets (${report.cadetRows?.length || 0})` },
                { key: 'PLATOON', label: `Platoon-Wise (${report.platoonBreakdown?.length || 0})` },
                { key: 'HIS_SWS', label: `His-SWS (${report.hisSws?.totalRoster || 0})` },
                { key: 'HER_SWS', label: `Her-SWS (${report.herSws?.totalRoster || 0})` },
                { key: 'UNASSIGNED', label: `Unassigned / Other (${report.unassigned?.totalRoster || 0})` },
                { key: 'CORRECTIONS', label: `Corrections Audit (${report.correctionLogs?.length || 0})` },
              ].map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setActiveListTab(tab.key as any)}
                  className={activeListTab === tab.key ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {activeListTab === 'PLATOON' ? (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                  <thead>
                    <tr style={{ background: 'var(--navy-primary)', color: 'var(--white-pure)', textAlign: 'left' }}>
                      <th style={{ padding: '0.65rem 0.85rem' }}>Platoon</th>
                      <th style={{ padding: '0.65rem 0.85rem' }}>Roster</th>
                      <th style={{ padding: '0.65rem 0.85rem' }}>Eligible</th>
                      <th style={{ padding: '0.65rem 0.85rem' }}>Present</th>
                      <th style={{ padding: '0.65rem 0.85rem' }}>Absent</th>
                      <th style={{ padding: '0.65rem 0.85rem' }}>Excused</th>
                      <th style={{ padding: '0.65rem 0.85rem' }}>Attendance %</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(report.platoonBreakdown || []).map((p: any) => (
                      <tr key={p.platoon} style={{ borderBottom: '1px solid var(--white-border)' }}>
                        <td style={{ padding: '0.65rem 0.85rem', fontWeight: 700 }}>{p.platoon}</td>
                        <td style={{ padding: '0.65rem 0.85rem' }}>{p.totalRoster}</td>
                        <td style={{ padding: '0.65rem 0.85rem' }}>{p.eligible}</td>
                        <td style={{ padding: '0.65rem 0.85rem', color: 'var(--color-success)', fontWeight: 700 }}>{p.present}</td>
                        <td style={{ padding: '0.65rem 0.85rem', color: 'var(--color-error)' }}>{p.absent}</td>
                        <td style={{ padding: '0.65rem 0.85rem' }}>{p.excused}</td>
                        <td style={{ padding: '0.65rem 0.85rem', fontWeight: 700 }}>{p.percentage}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : activeListTab === 'CORRECTIONS' ? (
              <div style={{ overflowX: 'auto' }}>
                {(report.correctionLogs || []).length === 0 ? (
                  <p style={{ color: 'var(--navy-text-muted)', padding: '1rem' }}>No manual attendance corrections logged for this session.</p>
                ) : (
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.84rem' }}>
                    <thead>
                      <tr style={{ background: 'var(--navy-primary)', color: 'var(--white-pure)', textAlign: 'left' }}>
                        <th style={{ padding: '0.65rem 0.85rem' }}>When</th>
                        <th style={{ padding: '0.65rem 0.85rem' }}>Change</th>
                        <th style={{ padding: '0.65rem 0.85rem' }}>Mandatory Reason</th>
                        <th style={{ padding: '0.65rem 0.85rem' }}>Corrected By</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(report.correctionLogs || []).map((log: any) => (
                        <tr key={log.id} style={{ borderBottom: '1px solid var(--white-border)' }}>
                          <td style={{ padding: '0.65rem 0.85rem' }}>{new Date(log.createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</td>
                          <td style={{ padding: '0.65rem 0.85rem' }}>{log.previousStatus} → <strong>{log.newStatus}</strong></td>
                          <td style={{ padding: '0.65rem 0.85rem' }}>{log.reason}</td>
                          <td style={{ padding: '0.65rem 0.85rem' }}>{log.correctedByName}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.84rem' }}>
                  <thead>
                    <tr style={{ background: 'var(--navy-primary)', color: 'var(--white-pure)', textAlign: 'left' }}>
                      <th style={{ padding: '0.65rem 0.8rem' }}>Cadet Name</th>
                      <th style={{ padding: '0.65rem 0.8rem' }}>Cadet ID</th>
                      <th style={{ padding: '0.65rem 0.8rem' }}>Platoon</th>
                      <th style={{ padding: '0.65rem 0.8rem' }}>Category</th>
                      <th style={{ padding: '0.65rem 0.8rem' }}>NCC Division</th>
                      <th style={{ padding: '0.65rem 0.8rem' }}>Status</th>
                      <th style={{ padding: '0.65rem 0.8rem' }}>Time (IST)</th>
                      <th style={{ padding: '0.65rem 0.8rem' }}>Method</th>
                      <th className="ncc-print-hide" style={{ padding: '0.65rem 0.8rem', textAlign: 'right' }}>Override</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleRows.map((row) => (
                      <tr key={row.cadetId} style={{ borderBottom: '1px solid var(--white-border)' }}>
                        <td style={{ padding: '0.6rem 0.8rem', fontWeight: 600 }}>{row.fullName}</td>
                        <td style={{ padding: '0.6rem 0.8rem' }}>{row.regimentalNumber}</td>
                        <td style={{ padding: '0.6rem 0.8rem' }}>{row.platoonName}</td>
                        <td style={{ padding: '0.6rem 0.8rem' }}>{row.categoryLabel}</td>
                        <td style={{ padding: '0.6rem 0.8rem' }}>{row.cadetCategoryLabel}</td>
                        <td style={{ padding: '0.6rem 0.8rem', fontWeight: 700 }}>{row.status}</td>
                        <td style={{ padding: '0.6rem 0.8rem' }}>{row.attendanceTime ? new Date(row.attendanceTime).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' }) : '—'}</td>
                        <td style={{ padding: '0.6rem 0.8rem', fontSize: '0.78rem' }}>{row.verificationMethod || '—'}</td>
                        <td className="ncc-print-hide" style={{ padding: '0.6rem 0.8rem', textAlign: 'right' }}>
                          <button
                            type="button"
                            onClick={() => { setCorrectingCadet(row); setCorrectionStatus('MANUAL_PRESENT'); setCorrectionReason(''); }}
                            className="btn-secondary btn-sm"
                            style={{ fontSize: '0.74rem', padding: '0.22rem 0.5rem' }}
                          >
                            Correct
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {correctingCadet && (
              <form
                onSubmit={handleSubmitCorrection}
                className="ncc-print-hide"
                style={{ marginTop: '1rem', padding: '1rem', borderRadius: '8px', border: '1px solid var(--navy-badge-border)', background: 'var(--navy-badge-bg)' }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontWeight: 700, color: 'var(--navy-primary)', marginBottom: '0.6rem' }}>
                  <ShieldCheck size={16} />
                  <span>Audited Correction for {correctingCadet.fullName} ({correctingCadet.regimentalNumber})</span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '180px 1fr', gap: '0.75rem', alignItems: 'center' }}>
                  <select
                    value={correctionStatus}
                    onChange={(e) => setCorrectionStatus(e.target.value as any)}
                    style={{ padding: '0.5rem', borderRadius: '6px', border: '1px solid var(--white-border)' }}
                  >
                    <option value="MANUAL_PRESENT">MANUAL_PRESENT</option>
                    <option value="ABSENT">ABSENT</option>
                    <option value="EXCUSED">EXCUSED</option>
                    <option value="PENDING_REVIEW">PENDING_REVIEW</option>
                  </select>
                  <input
                    type="text"
                    required
                    minLength={8}
                    placeholder="Mandatory reason (at least 8 characters)..."
                    value={correctionReason}
                    onChange={(e) => setCorrectionReason(e.target.value)}
                    style={{ padding: '0.5rem 0.7rem', borderRadius: '6px', border: '1px solid var(--white-border)' }}
                  />
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.75rem' }}>
                  <button type="button" onClick={() => setCorrectingCadet(null)} className="btn-secondary btn-sm">Cancel</button>
                  <button type="submit" disabled={submittingCorrection} className="btn-primary btn-sm">
                    {submittingCorrection ? 'Saving...' : 'Save Audited Correction'}
                  </button>
                </div>
              </form>
            )}
          </>
        )}
      </div>
    </div>
  );
};
