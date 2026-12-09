import React, { useState, useEffect, useRef } from 'react';
import {
  Users,
  CalendarCheck,
  FileText,
  RefreshCw,
  CheckCircle2,
  X,
  Shield,
  Eye,
} from 'lucide-react';
import { safeApiFetch } from '../../utils/api';

interface ApprovalCenterViewProps {
  role?: string;
  token?: string | null;
  pendingRegistrations?: any[];
  onReviewRegistration?: (cadet: any) => void;
  onRefreshRegistrations?: () => void;
  leaveApplications?: any[];
  onProcessLeave?: (leave: any, action: string, remarks: string) => Promise<void>;
  onRefreshLeaves?: () => void;
  officerRequests?: any[];
  onProcessRequest?: (request: any, action: string, remarks: string) => Promise<void>;
  onRefreshRequests?: () => void;
}

export const ApprovalCenterView: React.FC<ApprovalCenterViewProps> = ({
  role = 'ADMIN_ANO',
  token: propToken,
  pendingRegistrations: propRegistrations,
  leaveApplications: propLeaves,
  officerRequests: propRequests,
}) => {
  const token = propToken || localStorage.getItem('token');
  const [viewCadetDossier, setViewCadetDossier] = useState<any | null>(null);
  const [activeApprovalTab, setActiveApprovalTab] = useState<'registrations' | 'leaves' | 'requests'>('registrations');

  const [registrations, setRegistrations] = useState<any[]>(propRegistrations || []);
  const [leaves, setLeaves] = useState<any[]>(propLeaves || []);
  const [requests, setRequests] = useState<any[]>(propRequests || []);
  const [loading, setLoading] = useState(false);

  const [actionModal, setActionModal] = useState<{
    type: 'registration' | 'leave' | 'request';
    item: any;
    action: string;
  } | null>(null);
  const [remarks, setRemarks] = useState('');
  const [approvalInputs, setApprovalInputs] = useState<Record<string, { remarks: string; platoonName: string }>>({});
  const [availablePlatoons, setAvailablePlatoons] = useState<string[]>([]);
  const [processing, setProcessing] = useState(false);
  const [processingCadetId, setProcessingCadetId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; message: string } | null>(null);
  const processingRef = useRef(false);

  const fetchAllData = async () => {
    setLoading(true);
    try {
      const [regRes, leaveRes, reqRes, platoonsRes] = await Promise.all([
        safeApiFetch('/api/reviews/pending').then((r) => r.data).catch(() => ({ applications: [] })),
        safeApiFetch('/api/leave/pending').then((r) => r.data).catch(() => ({ leaves: [] })),
        safeApiFetch('/api/requests/officer').then((r) => r.data).catch(() => ({ requests: [] })),
        role === 'ADMIN_ANO'
          ? safeApiFetch('/api/admin/platoons').then((r) => r.data).catch(() => ({ platoons: [] }))
          : Promise.resolve({ platoons: [] }),
      ]);

      const pendingRegs = regRes?.applications || regRes?.users || [];
      setRegistrations(pendingRegs);
      setLeaves(leaveRes?.leaves || []);
      setRequests(reqRes?.requests || []);
      setAvailablePlatoons(Array.isArray(platoonsRes?.platoons)
        ? platoonsRes.platoons.map((platoon: any) => typeof platoon === 'string' ? platoon : platoon?.name).filter(Boolean)
        : []);
    } catch (err) {
      console.error('Error fetching approval desk data:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAllData();
  }, [token, role]);

  useEffect(() => {
    if (actionModal) {
      setFeedback(null);
      setRemarks('');
    }
  }, [actionModal]);

  const handleConfirmAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!actionModal || processingRef.current) return;
    processingRef.current = true;
    setFeedback(null);
    setProcessing(true);

    try {
      if (actionModal.type === 'registration') {
        const { ok, data } = await safeApiFetch(`/api/reviews/${actionModal.item.id}/action`, {
          method: 'POST',
          body: JSON.stringify({
            action: actionModal.action,
            remarks,
          }),
        });

        if (!ok) {
          setFeedback({ kind: 'error', message: data?.message || 'Failed to process registration review.' });
          return;
        }
        setFeedback({ kind: 'success', message: data?.message || 'Registration review saved.' });
      } else if (actionModal.type === 'leave') {
        const { ok, data } = await safeApiFetch(`/api/leave/${actionModal.item.id}/review`, {
          method: 'POST',
          body: JSON.stringify({
            action: actionModal.action,
            remarks,
          }),
        });
        if (!ok) {
          setFeedback({ kind: 'error', message: data?.message || 'Failed to process leave action.' });
          return;
        }
      } else if (actionModal.type === 'request') {
        const { ok, data } = await safeApiFetch(`/api/requests/${actionModal.item.id}/action`, {
          method: 'POST',
          body: JSON.stringify({
            action: actionModal.action,
            remarks,
          }),
        });
        if (!ok) {
          setFeedback({ kind: 'error', message: data?.message || 'Failed to process request action.' });
          return;
        }
      }

      setActionModal(null);
      setRemarks('');
      if (viewCadetDossier && viewCadetDossier.id === actionModal.item.id) {
        setViewCadetDossier(null);
      }
      await fetchAllData();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('ncc:data-updated'));
      }
    } catch (err: any) {
      console.error('Error processing approval action:', err);
      setFeedback({ kind: 'error', message: err?.message || 'The action failed. Check the connection and try again.' });
    } finally {
      processingRef.current = false;
      setProcessing(false);
    }
  };

  const updateApprovalInput = (cadetId: string, field: 'remarks' | 'platoonName', value: string) => {
    setApprovalInputs((current) => ({
      ...current,
      [cadetId]: { ...(current[cadetId] || { remarks: '', platoonName: '' }), [field]: value },
    }));
  };

  const handleFinalApproval = async (cadet: any) => {
    if (processingRef.current) return;
    const input = approvalInputs[cadet.id] || { remarks: '', platoonName: '' };
    if (!input.platoonName) {
      setFeedback({ kind: 'error', message: 'Select an official platoon assignment before final approval. The requested platoon is only a preference.' });
      return;
    }
    if (!input.remarks.trim()) {
      setFeedback({ kind: 'error', message: 'Enter the ANO/Admin final approval remarks before sanctioning.' });
      return;
    }

    processingRef.current = true;
    setProcessingCadetId(cadet.id);
    setFeedback(null);
    try {
      const { ok, data } = await safeApiFetch(`/api/reviews/${cadet.id}/action`, {
        method: 'POST',
        body: JSON.stringify({ action: 'APPROVE', remarks: input.remarks.trim(), platoonName: input.platoonName }),
      });
      if (!ok) {
        setFeedback({ kind: 'error', message: data?.message || 'Final approval failed. The application was not changed.' });
        return;
      }

      setFeedback({ kind: 'success', message: data?.message || 'Cadet approved and account activated.' });
      setViewCadetDossier(null);
      await fetchAllData();
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('ncc:data-updated'));
    } catch (err: any) {
      console.error('Final cadet approval request failed.');
      setFeedback({ kind: 'error', message: err?.message || 'Final approval failed. Check the connection and try again.' });
    } finally {
      processingRef.current = false;
      setProcessingCadetId(null);
    }
  };

  const totalPending = registrations.length + leaves.length + requests.length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      {/* Top Banner */}
      <div
        className="institutional-card"
        style={{
          borderLeft: '5px solid var(--navy-primary)',
          background: 'linear-gradient(135deg, var(--color-background) 0%, var(--color-surface) 100%)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '1rem',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            <h2 style={{ fontSize: '1.5rem', color: 'var(--navy-primary)', margin: 0 }}>
              Pending Approvals
            </h2>
            <span className="badge-institutional" style={{ background: 'var(--color-warning-soft)', color: 'var(--color-primary)', fontWeight: 800 }}>
              {totalPending} ACTIONABLE ITEMS PENDING
            </span>
          </div>
        </div>

        <button
          onClick={fetchAllData}
          disabled={loading}
          className="btn-secondary btn-sm"
          style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}
        >
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          <span>SYNC APPROVAL DESK</span>
        </button>
      </div>

      {feedback && (
        <div role={feedback.kind === 'error' ? 'alert' : 'status'} aria-live="polite" className="institutional-card" style={{
          borderLeft: `4px solid ${feedback.kind === 'error' ? 'var(--color-error)' : 'var(--color-success)'}`,
          color: feedback.kind === 'error' ? 'var(--color-error)' : 'var(--color-success)',
          padding: '0.8rem 1rem',
        }}>
          {feedback.message}
        </div>
      )}

      {/* Tabs */}
      <div style={{ display: 'flex', gap: '0.5rem', borderBottom: '2px solid var(--white-border)', paddingBottom: '0.5rem' }}>
        <button
          onClick={() => setActiveApprovalTab('registrations')}
          style={{
            background: activeApprovalTab === 'registrations' ? 'var(--navy-primary)' : 'var(--white-surface)',
            color: activeApprovalTab === 'registrations' ? 'var(--white-pure)' : 'var(--navy-primary)',
            border: '1px solid var(--white-border)',
            borderRadius: '4px',
            padding: '0.6rem 1rem',
            fontSize: '0.85rem',
            fontWeight: 700,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
          }}
        >
          <Users size={16} />
          <span>Cadet Registrations ({registrations.length})</span>
        </button>

        <button
          onClick={() => setActiveApprovalTab('leaves')}
          style={{
            background: activeApprovalTab === 'leaves' ? 'var(--navy-primary)' : 'var(--white-surface)',
            color: activeApprovalTab === 'leaves' ? 'var(--white-pure)' : 'var(--navy-primary)',
            border: '1px solid var(--white-border)',
            borderRadius: '4px',
            padding: '0.6rem 1rem',
            fontSize: '0.85rem',
            fontWeight: 700,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
          }}
        >
          <CalendarCheck size={16} />
          <span>Leave Sanctions ({leaves.length})</span>
        </button>

        <button
          onClick={() => setActiveApprovalTab('requests')}
          style={{
            background: activeApprovalTab === 'requests' ? 'var(--navy-primary)' : 'var(--white-surface)',
            color: activeApprovalTab === 'requests' ? 'var(--white-pure)' : 'var(--navy-primary)',
            border: '1px solid var(--white-border)',
            borderRadius: '4px',
            padding: '0.6rem 1rem',
            fontSize: '0.85rem',
            fontWeight: 700,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
          }}
        >
          <FileText size={16} />
          <span>Unit Cadet Requests ({requests.length})</span>
        </button>
      </div>

      {/* Content for Active Tab */}
      {/* 1. CADET REGISTRATIONS TAB */}
      {activeApprovalTab === 'registrations' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          {registrations.length === 0 ? (
            <div className="institutional-card" style={{ textAlign: 'center', padding: '3rem' }}>
              <CheckCircle2 size={36} style={{ color: 'var(--color-success)', margin: '0 auto 1rem' }} />
              <h4>Registration Queue Clear</h4>
              <p style={{ color: 'var(--navy-text-muted)', fontSize: '0.88rem' }}>
                All pending cadet registration dossiers have been evaluated.
              </p>
            </div>
          ) : (
            registrations.map((cadet) => {
              const reviewHistory = cadet.applicationReviews || [];
              // The pending endpoint returns review history newest-first. Sort
              // chronologically before locating a correction-cycle boundary so
              // the stepper reflects the same cycle as backend authorization.
              const chronologicalReviewHistory = [...reviewHistory].sort((left: any, right: any) =>
                new Date(left.createdAt || 0).getTime() - new Date(right.createdAt || 0).getTime()
              );
              const lastCycleReset = chronologicalReviewHistory.reduce((last: number, review: any, index: number) =>
                ['RETURN', 'HOLD', 'CORRECTION_REQUESTED'].includes(String(review.action).toUpperCase()) ? index : last, -1);
              const currentCycleReviews = chronologicalReviewHistory.slice(lastCycleReset + 1);
              const seniorReview = currentCycleReviews.find((r: any) =>
                (r.stage === 'SENIOR_REVIEW' || r.stage === 'SENIOR_FORWARDED') && ['FORWARD', 'APPROVE'].includes(r.action)
              );
              const hasSeniorReviewed = !!seniorReview;
              const seniorReviewerName = seniorReview?.reviewer?.fullName || 'Senior Cadet';

              const platoonReview = currentCycleReviews.find((r: any) =>
                (r.stage === 'PLATOON_SENIOR_REVIEW' || r.stage === 'PLATOON_SENIOR_FORWARDED') && ['FORWARD', 'APPROVE'].includes(r.action)
              );
              const hasPlatoonReviewed = !!platoonReview;
              const platoonReviewerName = platoonReview?.reviewer?.fullName || 'Platoon Senior';

              const isSeniorOfficer = role === 'SENIOR';
              const isPlatoonSeniorOfficer = role === 'PLATOON_SENIOR';
              const isAnoOfficer = role === 'ADMIN_ANO';

              return (
                <div key={cadet.id} className="institutional-card" style={{ borderLeft: '4px solid var(--navy-primary)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '1rem', marginBottom: '0.75rem' }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <h3 style={{ fontSize: '1.15rem', color: 'var(--navy-primary)', margin: 0 }}>
                          {cadet.name || cadet.fullName}
                        </h3>
                        <span className="badge-institutional" style={{ background: 'var(--color-warning-soft)', color: 'var(--color-primary)' }}>
                          {hasPlatoonReviewed ? 'PLATOON SENIOR REVIEWED' : hasSeniorReviewed ? 'SENIOR REVIEWED' : (cadet.status || 'UNDER_REVIEW')}
                        </span>
                        <span className="badge-institutional">Requested: {cadet.requestedPlatoonName || cadet.platoonName || 'Unassigned'}</span>
                        {cadet.cadetCategory && <span className="badge-institutional">{cadet.cadetCategory === 'SW' ? 'Senior Wing' : cadet.cadetCategory === 'SD' ? 'Senior Division' : cadet.cadetCategory}</span>}
                        {cadet.biometricTemplate ? (
                          <span className="badge-institutional" style={{ background: 'var(--color-success-soft)', color: 'var(--color-success)' }}>
                            ✓ Biometrics Ready
                          </span>
                        ) : (
                          <span className="badge-institutional" style={{ background: 'var(--color-error-soft)', color: 'var(--color-error)' }}>
                            Face Not Registered
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: '0.85rem', color: 'var(--navy-text-muted)', marginTop: '0.35rem' }}>
                        Regimental No: <strong>{cadet.regimentalNumber}</strong> &bull; Roll: <strong>{cadet.collegeRollNumber}</strong> &bull; Email: <strong>{cadet.email}</strong> &bull; Branch: <strong>{cadet.branch} ({cadet.year})</strong>
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                      <button
                        onClick={() => setViewCadetDossier(cadet)}
                        className="btn-secondary btn-sm"
                        style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', borderColor: 'var(--navy-primary)', color: 'var(--navy-primary)' }}
                      >
                        <Eye size={14} />
                        <span>VIEW FULL PROFILE</span>
                      </button>

                      {isAnoOfficer ? (
                        <>
                          <button
                            onClick={() => void handleFinalApproval(cadet)}
                            disabled={processingCadetId === cadet.id}
                            className="btn-primary btn-sm"
                          >
                            {processingCadetId === cadet.id ? 'Processing…' : 'Sanction & Commission (ACTIVE)'}
                          </button>
                          <button
                            onClick={() => setActionModal({ type: 'registration', item: cadet, action: 'RETURN' })}
                            className="btn-secondary btn-sm"
                            style={{ color: 'var(--color-primary)', borderColor: 'var(--color-gold)' }}
                          >
                            Return
                          </button>
                          <button
                            onClick={() => setActionModal({ type: 'registration', item: cadet, action: 'REJECT' })}
                            className="btn-secondary btn-sm"
                            style={{ color: 'var(--color-error)', borderColor: 'var(--color-error-border)' }}
                          >
                            Reject
                          </button>
                        </>
                      ) : isSeniorOfficer ? (
                        hasSeniorReviewed ? (
                          <span
                            style={{
                              fontSize: '0.78rem',
                              color: 'var(--color-success)',
                              fontWeight: 700,
                              padding: '0.4rem 0.75rem',
                              background: 'var(--color-success-soft)',
                              borderRadius: '4px',
                              border: '1px solid var(--color-success-border)',
                            }}
                          >
                            ✓ Senior Review Completed
                          </span>
                        ) : (
                          <>
                            <button
                              onClick={() =>
                                setActionModal({
                                  type: 'registration',
                                  item: cadet,
                                  action: 'FORWARD',
                                })
                              }
                              className="btn-primary btn-sm"
                            >
                              Endorse &amp; send to Platoon Senior
                            </button>
                            <button
                              onClick={() => setActionModal({ type: 'registration', item: cadet, action: 'RETURN' })}
                              className="btn-secondary btn-sm"
                              style={{ color: 'var(--color-primary)', borderColor: 'var(--color-gold)' }}
                            >
                              Return
                            </button>
                          </>
                        )
                      ) : isPlatoonSeniorOfficer ? (
                        hasPlatoonReviewed ? (
                          <span
                            style={{
                              fontSize: '0.78rem',
                              color: 'var(--color-success)',
                              fontWeight: 700,
                              padding: '0.4rem 0.75rem',
                              background: 'var(--color-success-soft)',
                              borderRadius: '4px',
                              border: '1px solid var(--color-success-border)',
                            }}
                          >
                            ✓ Platoon Senior Endorsed
                          </span>
                        ) : (
                          <>
                            <button
                              onClick={() =>
                                setActionModal({
                                  type: 'registration',
                                  item: cadet,
                                  action: 'FORWARD',
                                })
                              }
                              className="btn-primary btn-sm"
                            >
                              Recommend acceptance to ANO/Admin
                            </button>
                            <button
                              onClick={() => setActionModal({ type: 'registration', item: cadet, action: 'RETURN' })}
                              className="btn-secondary btn-sm"
                              style={{ color: 'var(--color-primary)', borderColor: 'var(--color-gold)' }}
                            >
                              Return
                            </button>
                          </>
                        )
                      ) : null}
                    </div>
                  </div>

                  {isAnoOfficer && (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.75rem', marginBottom: '0.75rem' }}>
                      <label style={{ display: 'grid', gap: '0.3rem', fontSize: '0.76rem', fontWeight: 700, color: 'var(--navy-primary)' }}>
                        OFFICIAL PLATOON ASSIGNMENT
                        <select value={approvalInputs[cadet.id]?.platoonName || ''} onChange={(e) => updateApprovalInput(cadet.id, 'platoonName', e.target.value)} style={{ width: '100%', minHeight: 40, padding: '0.5rem', borderRadius: 4, border: '1px solid var(--navy-border)', font: 'inherit' }}>
                          <option value="">Select an official platoon</option>
                          {availablePlatoons.map((name) => <option key={name} value={name}>{name}{name === cadet.requestedPlatoonName ? ' (requested preference)' : ''}</option>)}
                        </select>
                      </label>
                      <label style={{ display: 'grid', gap: '0.3rem', fontSize: '0.76rem', fontWeight: 700, color: 'var(--navy-primary)' }}>
                        ANO / ADMIN FINAL REMARKS
                        <textarea rows={2} value={approvalInputs[cadet.id]?.remarks || ''} onChange={(e) => updateApprovalInput(cadet.id, 'remarks', e.target.value)} placeholder="Enter final sanction remarks" style={{ width: '100%', padding: '0.5rem', borderRadius: 4, border: '1px solid var(--navy-border)', font: 'inherit', resize: 'vertical' }} />
                      </label>
                      <small style={{ gridColumn: '1 / -1', color: 'var(--navy-text-muted)' }}>The requested platoon is a preference. Choose the authoritative assignment before activation.</small>
                    </div>
                  )}

                  {/* 4-Stage Cadet Registration Pipeline Stepper */}
                  <div style={{ backgroundColor: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: '6px', padding: '0.65rem 0.85rem', margin: '0.65rem 0' }}>
                    <div style={{ fontSize: '0.7rem', fontWeight: 800, color: 'var(--navy-primary)', letterSpacing: '0.08em', marginBottom: '0.45rem' }}>
                      CADET ONBOARDING PIPELINE:
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '0.5rem', textAlign: 'center' }}>
                      <div>
                        <div style={{ fontSize: '0.74rem', fontWeight: 800, color: 'var(--color-success)' }}>✓ 1. Registered</div>
                        <div style={{ fontSize: '0.68rem', color: 'var(--color-text-secondary)' }}>Online Application</div>
                      </div>
                      <div>
                        <div style={{ fontSize: '0.74rem', fontWeight: 800, color: hasSeniorReviewed ? 'var(--color-success)' : 'var(--color-primary)' }}>
                          {hasSeniorReviewed ? `✓ 2. Senior Review` : '● 2. Senior Review'}
                        </div>
                        <div style={{ fontSize: '0.68rem', color: 'var(--color-text-secondary)' }}>
                          {hasSeniorReviewed ? seniorReviewerName : 'Squad Endorsement'}
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: '0.74rem', fontWeight: 800, color: hasPlatoonReviewed ? 'var(--color-success)' : (hasSeniorReviewed ? 'var(--color-primary)' : 'var(--color-disabled)') }}>
                          {hasPlatoonReviewed ? `✓ 3. Platoon Sr.` : (hasSeniorReviewed ? '● 3. Platoon Sr.' : '3. Platoon Sr.')}
                        </div>
                        <div style={{ fontSize: '0.68rem', color: 'var(--color-text-secondary)' }}>
                          {hasPlatoonReviewed ? platoonReviewerName : 'Platoon Endorsement'}
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: '0.74rem', fontWeight: 800, color: hasPlatoonReviewed || hasSeniorReviewed ? 'var(--color-primary)' : 'var(--color-disabled)' }}>
                          4. ANO Final Approval
                        </div>
                        <div style={{ fontSize: '0.68rem', color: 'var(--color-text-secondary)' }}>Associate NCC Officer</div>
                      </div>
                    </div>
                  </div>

                  {cadet.enrollmentDetails && (
                    <div style={{ fontSize: '0.82rem', background: 'var(--white-surface)', padding: '0.5rem 0.75rem', borderRadius: '4px' }}>
                      <strong>Enrollment Bio / Prior Certifications:</strong> {cadet.enrollmentDetails}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* 2. LEAVE APPLICATIONS TAB */}
      {activeApprovalTab === 'leaves' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          {leaves.length === 0 ? (
            <div className="institutional-card" style={{ textAlign: 'center', padding: '3rem' }}>
              <CheckCircle2 size={36} style={{ color: 'var(--color-success)', margin: '0 auto 1rem' }} />
              <h4>No Pending Leave Sanctions</h4>
              <p style={{ color: 'var(--navy-text-muted)', fontSize: '0.88rem' }}>
                There are currently no leave requests awaiting action at your level.
              </p>
            </div>
          ) : (
            leaves.map((leave) => {
              const cadetName = leave.cadet?.fullName || leave.user?.name || 'Cadet';
              const regNo = leave.cadet?.regimentalNumber || leave.user?.regimentalNumber || 'N/A';
              const platoon = leave.cadet?.platoonName || leave.cadet?.platoon || 'Unit Platoon';
              const reviews = leave.leaveReviews || leave.reviewRecords || [];

              // Multi-tier workflow status helpers
              const isApproved = leave.status === 'APPROVED';
              const isRejected = leave.status === 'REJECTED';
              const isReturned = leave.status === 'RETURNED';
              const isCancelled = leave.status === 'CANCELLED';

              const isSeniorPending = ['SUBMITTED', 'SENIOR_REVIEW', 'PENDING'].includes(leave.status);
              const isPlatoonSeniorPending = leave.status === 'PLATOON_SENIOR_REVIEW';
              const isAnoPending = leave.status === 'ANO_REVIEW';

              // Determine whether current user role can act on this leave
              const canAct =
                !isApproved && !isRejected && !isCancelled &&
                ((role === 'SENIOR' && isSeniorPending) ||
                 (role === 'PLATOON_SENIOR' && (isPlatoonSeniorPending || isSeniorPending)) ||
                 (role === 'ADMIN_ANO'));

              return (
                <div
                  key={leave.id}
                  className="institutional-card"
                  style={{
                    borderLeft: `4px solid ${
                      isApproved ? 'var(--color-success)' :
                      isRejected ? 'var(--color-error)' :
                      isReturned ? 'var(--color-primary)' :
                      isCancelled ? 'var(--color-disabled)' : 'var(--color-accent)'
                    }`,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '1rem', marginBottom: '0.75rem' }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '1.1rem', fontWeight: 700, color: 'var(--navy-primary)' }}>
                          {cadetName} ({regNo})
                        </span>
                        <span
                          className="badge-institutional"
                          style={{
                            background: isApproved ? 'var(--color-success-soft)' : isRejected ? 'var(--color-error-soft)' : isReturned ? 'var(--color-warning-soft)' : 'var(--color-info-soft)',
                            color: isApproved ? 'var(--color-success)' : isRejected ? 'var(--color-error)' : isReturned ? 'var(--color-primary)' : 'var(--color-accent)',
                            fontWeight: 700,
                          }}
                        >
                          {leave.status === 'SUBMITTED' ? 'STAGE 1: SENIOR REVIEW' :
                           leave.status === 'SENIOR_REVIEW' ? 'STAGE 1: SENIOR REVIEW' :
                           leave.status === 'PLATOON_SENIOR_REVIEW' ? 'STAGE 2: PLATOON SR. REVIEW' :
                           leave.status === 'ANO_REVIEW' ? 'STAGE 3: AWAITING ANO SANCTION' :
                           leave.status}
                        </span>
                        <span className="badge-institutional">{leave.leaveType} LEAVE</span>
                      </div>
                      <div style={{ fontSize: '0.85rem', color: 'var(--navy-text-muted)', marginTop: '0.25rem' }}>
                        Platoon: <strong>{platoon}</strong> &bull; Duration: <strong>{new Date(leave.startDate).toLocaleDateString('en-IN')}</strong> to <strong>{new Date(leave.endDate).toLocaleDateString('en-IN')}</strong>
                      </div>
                    </div>

                    {canAct && (
                      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <button
                          onClick={() => setActionModal({
                            type: 'leave',
                            item: leave,
                            action: role === 'ADMIN_ANO' ? 'APPROVE' : 'FORWARD',
                          })}
                          className="btn-primary btn-sm"
                        >
                          {role === 'ADMIN_ANO'
                            ? 'Sanction & Final Approve'
                            : role === 'PLATOON_SENIOR'
                            ? 'Recommend & Forward to ANO'
                            : 'Endorse & Forward to Platoon Senior'}
                        </button>
                        <button
                          onClick={() => setActionModal({ type: 'leave', item: leave, action: 'RETURN' })}
                          className="btn-secondary btn-sm"
                          style={{ color: 'var(--color-primary)', borderColor: 'var(--color-gold)' }}
                        >
                          Return
                        </button>
                        <button
                          onClick={() => setActionModal({ type: 'leave', item: leave, action: 'REJECT' })}
                          className="btn-secondary btn-sm"
                          style={{ color: 'var(--color-error)', borderColor: 'var(--color-error-border)' }}
                        >
                              Recommend rejection to ANO/Admin
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Multi-tier Stage Progression Bar */}
                  <div style={{ background: 'var(--color-surface)', padding: '0.5rem 0.75rem', borderRadius: '4px', border: '1px solid var(--color-border)', marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', fontSize: '0.78rem' }}>
                    <span style={{ fontWeight: 700, color: 'var(--navy-primary)' }}>Workflow Stage:</span>
                    <span style={{ color: leave.status !== 'SUBMITTED' ? 'var(--color-success)' : 'var(--color-accent)', fontWeight: 600 }}>
                      1. Cadet Submission ✓
                    </span>
                    <span style={{ color: 'var(--color-disabled)' }}>➔</span>
                    <span style={{
                      color: ['PLATOON_SENIOR_REVIEW', 'ANO_REVIEW', 'APPROVED'].includes(leave.status) ? 'var(--color-success)' :
                             leave.status === 'SUBMITTED' || leave.status === 'SENIOR_REVIEW' ? 'var(--color-primary)' : 'var(--color-disabled)',
                      fontWeight: 600,
                    }}>
                      2. Senior Endorsement {['PLATOON_SENIOR_REVIEW', 'ANO_REVIEW', 'APPROVED'].includes(leave.status) ? '✓' : ''}
                    </span>
                    <span style={{ color: 'var(--color-disabled)' }}>➔</span>
                    <span style={{
                      color: ['ANO_REVIEW', 'APPROVED'].includes(leave.status) ? 'var(--color-success)' :
                             leave.status === 'PLATOON_SENIOR_REVIEW' ? 'var(--color-primary)' : 'var(--color-disabled)',
                      fontWeight: 600,
                    }}>
                      3. Platoon Senior Review {['ANO_REVIEW', 'APPROVED'].includes(leave.status) ? '✓' : ''}
                    </span>
                    <span style={{ color: 'var(--color-disabled)' }}>➔</span>
                    <span style={{
                      color: isApproved ? 'var(--color-success)' : isAnoPending ? 'var(--color-primary)' : 'var(--color-disabled)',
                      fontWeight: 600,
                    }}>
                      4. ANO Final Sanction {isApproved ? '✓' : ''}
                    </span>
                  </div>

                  <div style={{ fontSize: '0.85rem', color: 'var(--navy-text-muted)' }}>
                    <strong>Grounds for Leave:</strong> {leave.reason}
                    {leave.remarks && (
                      <div style={{ marginTop: '0.25rem', color: 'var(--color-text)' }}>
                        <strong>Latest Remarks:</strong> {leave.remarks}
                      </div>
                    )}
                  </div>

                  {reviews && reviews.length > 0 && (
                    <div style={{ marginTop: '0.5rem', paddingTop: '0.5rem', borderTop: '1px dashed var(--white-border)', fontSize: '0.8rem', color: 'var(--navy-text-muted)' }}>
                      <strong>Review Trail:</strong>{' '}
                      {reviews.map((r: any) => `${r.reviewer?.fullName || r.reviewerRole || 'Reviewer'} (${r.action}): "${r.remarks || 'No remarks'}"`).join(' → ')}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* 3. UNIT CADET REQUESTS TAB */}
      {activeApprovalTab === 'requests' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          {requests.length === 0 ? (
            <div className="institutional-card" style={{ textAlign: 'center', padding: '3rem' }}>
              <CheckCircle2 size={36} style={{ color: 'var(--color-success)', margin: '0 auto 1rem' }} />
              <h4>No Formal Requests Pending</h4>
              <p style={{ color: 'var(--navy-text-muted)', fontSize: '0.88rem' }}>
                Cadet profile corrections and special requests are processed here.
              </p>
            </div>
          ) : (
            requests.map((req) => (
              <div
                key={req.id}
                className="institutional-card"
                style={{ borderLeft: '4px solid var(--navy-hover)' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '1rem', marginBottom: '0.75rem' }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      <span style={{ fontSize: '1.1rem', fontWeight: 700, color: 'var(--navy-primary)' }}>
                        {req.cadet?.name || 'Cadet'}
                      </span>
                      <span className="badge-institutional">{req.requestType}</span>
                      <span className="badge-institutional" style={{ background: 'var(--color-info-soft)', color: 'var(--color-accent)' }}>
                        {req.priority}
                      </span>
                    </div>
                    <div style={{ fontSize: '0.85rem', color: 'var(--navy-text-muted)', marginTop: '0.25rem' }}>
                      {req.cadet?.regimentalNumber} &bull; {req.cadet?.platoon || 'Unit Platoon'}
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: '0.5rem' }}>
                    <button
                      onClick={() => setActionModal({ type: 'request', item: req, action: role === 'ADMIN_ANO' ? 'APPROVE' : 'FORWARD' })}
                      className="btn-primary btn-sm"
                    >
                      {role === 'ADMIN_ANO' ? 'Resolve & Sanction' : 'Forward to ANO'}
                    </button>
                    <button
                      onClick={() => setActionModal({ type: 'request', item: req, action: 'RETURN' })}
                      className="btn-secondary btn-sm"
                      style={{ color: 'var(--color-primary)', borderColor: 'var(--color-gold)' }}
                    >
                      Request Info
                    </button>
                    <button
                      onClick={() => setActionModal({ type: 'request', item: req, action: 'REJECT' })}
                      className="btn-secondary btn-sm"
                      style={{ color: 'var(--color-error)', borderColor: 'var(--color-error-border)' }}
                    >
                      Decline
                    </button>
                  </div>
                </div>

                <h4 style={{ fontSize: '0.95rem', color: 'var(--navy-primary)', margin: '0.25rem 0' }}>{req.title}</h4>
                <p style={{ fontSize: '0.85rem', color: 'var(--navy-text-muted)', lineHeight: '1.5' }}>
                  {req.description}
                </p>
              </div>
            ))
          )}
        </div>
      )}

      {/* Action Dialog Modal */}
      {actionModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(7, 26, 51, 0.75)',
            backdropFilter: 'blur(4px)',
            zIndex: 10000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1rem',
          }}
          onClick={() => { if (!processing) setActionModal(null); }}
        >
          <div
            style={{
              backgroundColor: 'var(--white-pure)',
              border: '2px solid var(--navy-primary)',
              borderRadius: '6px',
              width: '100%',
              maxWidth: '520px',
              boxShadow: 'var(--shadow-xl)',
              overflow: 'hidden',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              style={{
                backgroundColor: 'var(--navy-primary)',
                color: 'var(--white-pure)',
                padding: '1rem 1.25rem',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <h3 style={{ fontSize: '1.1rem', color: 'var(--white-pure)', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <Shield size={18} />
                Execute Command Action: {actionModal.action}
              </h3>
              <button
                onClick={() => setActionModal(null)}
                disabled={processing}
                style={{ background: 'none', border: 'none', color: 'var(--white-pure)', cursor: 'pointer', fontSize: '1.2rem' }}
              >
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleConfirmAction} style={{ padding: '1.25rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 700, color: 'var(--navy-primary)', marginBottom: '0.35rem' }}>
                  COMMANDING OFFICER REMARKS *
                </label>
                <textarea
                  rows={3}
                  required
                  placeholder="Enter turnout notes, compliance observations, or grounds for action..."
                  value={remarks}
                  onChange={(e) => setRemarks(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '0.6rem',
                    borderRadius: '4px',
                    border: '1px solid var(--navy-border)',
                    fontSize: '0.85rem',
                    fontFamily: 'inherit',
                  }}
                />
              </div>

              {feedback?.kind === 'error' && (
                <div role="alert" aria-live="assertive" style={{ color: 'var(--color-error)', background: 'var(--color-error-soft)', border: '1px solid var(--color-error-border)', borderRadius: 4, padding: '0.65rem 0.8rem', fontSize: '0.82rem' }}>
                  {feedback.message}
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', paddingTop: '0.5rem', borderTop: '1px solid var(--white-border)' }}>
                <button
                  type="button"
                  onClick={() => setActionModal(null)}
                  disabled={processing}
                  className="btn-secondary btn-sm"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={processing}
                  className="btn-primary btn-sm"
                >
                  {processing ? 'Processing...' : 'Confirm & Sanction'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Full Cadet Profile Dossier Modal (Phase 2 & Phase 3) */}
      {viewCadetDossier && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(7, 26, 51, 0.8)',
            backdropFilter: 'blur(5px)',
            zIndex: 10001,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1.25rem',
            overflowY: 'auto',
          }}
          onClick={() => setViewCadetDossier(null)}
        >
          <div
            style={{
              backgroundColor: 'var(--white-pure)',
              border: '2px solid var(--navy-primary)',
              borderRadius: '8px',
              width: '100%',
              maxWidth: '720px',
              maxHeight: '90vh',
              display: 'flex',
              flexDirection: 'column',
              boxShadow: 'var(--shadow-xl)',
              overflow: 'hidden',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div
              style={{
                backgroundColor: 'var(--navy-primary)',
                color: 'var(--white-pure)',
                padding: '1rem 1.5rem',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <div>
                <span style={{ fontSize: '0.72rem', letterSpacing: '0.08em', color: 'var(--color-info-border)', fontWeight: 800 }}>
                  AIT NCC ENROLLMENT DOSSIER
                </span>
                <h3 style={{ fontSize: '1.2rem', color: 'var(--white-pure)', margin: '0.15rem 0 0', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <Shield size={18} />
                  Cadet Registration Profile
                </h3>
              </div>
              <button
                onClick={() => setViewCadetDossier(null)}
                style={{ background: 'none', border: 'none', color: 'var(--white-pure)', cursor: 'pointer', fontSize: '1.4rem' }}
              >
                &times;
              </button>
            </div>

            {/* Modal Body */}
            <div style={{ padding: '1.5rem', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
              {/* Cadet Banner */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '1.25rem',
                  padding: '1rem',
                  backgroundColor: 'var(--color-surface)',
                  borderRadius: '6px',
                  border: '1px solid var(--color-border)',
                }}
              >
                <div
                  style={{
                    width: '64px',
                    height: '64px',
                    borderRadius: '50%',
                    backgroundColor: 'var(--navy-primary)',
                    color: 'var(--color-background)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: '1.4rem',
                    fontWeight: 800,
                    overflow: 'hidden',
                    flexShrink: 0,
                  }}
                >
                  {viewCadetDossier.profilePhotoUrl ? (
                    <img
                      src={viewCadetDossier.profilePhotoUrl}
                      alt={viewCadetDossier.fullName}
                      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                    />
                  ) : (
                    (viewCadetDossier.fullName || 'CDT').slice(0, 2).toUpperCase()
                  )}
                </div>

                <div style={{ flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                    <h2 style={{ fontSize: '1.3rem', color: 'var(--navy-primary)', margin: 0, fontWeight: 800 }}>
                      {viewCadetDossier.fullName || viewCadetDossier.name}
                    </h2>
                    <span className="badge-institutional" style={{ background: 'var(--color-warning-soft)', color: 'var(--color-primary)' }}>
                      {viewCadetDossier.status}
                    </span>
                    <span className="badge-institutional">
                      {viewCadetDossier.requestedPlatoonName
                        ? `Requested ${viewCadetDossier.requestedPlatoonName} · Official assignment pending`
                        : viewCadetDossier.platoonName || viewCadetDossier.platoon || 'Official assignment pending'}
                    </span>
                  </div>
                  <div style={{ fontSize: '0.85rem', color: 'var(--navy-text-muted)', marginTop: '0.25rem' }}>
                    Regimental No: <strong>{viewCadetDossier.regimentalNumber}</strong> &bull; Roll: <strong>{viewCadetDossier.collegeRollNumber}</strong>
                  </div>
                </div>
              </div>

              {/* Personal & Academic Information Grid */}
              <div>
                <h4 style={{ fontSize: '0.85rem', color: 'var(--navy-primary)', letterSpacing: '0.05em', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.4rem', marginBottom: '0.75rem' }}>
                  CADET IDENTITY &amp; ACADEMIC RECORD
                </h4>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.75rem', fontSize: '0.85rem' }}>
                  <div>
                    <span style={{ color: 'var(--navy-text-muted)', display: 'block', fontSize: '0.75rem' }}>OFFICIAL EMAIL:</span>
                    <strong>{viewCadetDossier.email}</strong>
                  </div>
                  <div>
                    <span style={{ color: 'var(--navy-text-muted)', display: 'block', fontSize: '0.75rem' }}>PHONE NUMBER:</span>
                    <strong>{viewCadetDossier.phone || 'Not Provided'}</strong>
                  </div>
                  <div>
                    <span style={{ color: 'var(--navy-text-muted)', display: 'block', fontSize: '0.75rem' }}>ACADEMIC YEAR:</span>
                    <strong>{viewCadetDossier.year}</strong>
                  </div>
                  <div>
                    <span style={{ color: 'var(--navy-text-muted)', display: 'block', fontSize: '0.75rem' }}>ENGINEERING BRANCH:</span>
                    <strong>{viewCadetDossier.branch}</strong>
                  </div>
                  <div>
                    <span style={{ color: 'var(--navy-text-muted)', display: 'block', fontSize: '0.75rem' }}>DATE OF ENROLLMENT:</span>
                    <strong>{new Date(viewCadetDossier.dateOfJoining || viewCadetDossier.createdAt).toLocaleDateString()}</strong>
                  </div>
                  <div>
                    <span style={{ color: 'var(--navy-text-muted)', display: 'block', fontSize: '0.75rem' }}>SUBMISSION DATE &amp; TIME:</span>
                    <strong>{new Date(viewCadetDossier.createdAt).toLocaleString()}</strong>
                  </div>
                  <div>
                    <span style={{ color: 'var(--navy-text-muted)', display: 'block', fontSize: '0.75rem' }}>BATTALION &amp; COMPANY:</span>
                    <strong>{viewCadetDossier.battalion || '2 Maharashtra Bn NCC, Pune'} ({viewCadetDossier.company || 'Bravo Company'})</strong>
                  </div>
                  <div>
                    <span style={{ color: 'var(--navy-text-muted)', display: 'block', fontSize: '0.75rem' }}>GROUP HQ:</span>
                    <strong>{viewCadetDossier.group || 'Pune Group HQ'}</strong>
                  </div>
                </div>
              </div>

              {/* Biometric Status Section (Phase 8 Validation) */}
              <div>
                <h4 style={{ fontSize: '0.85rem', color: 'var(--navy-primary)', letterSpacing: '0.05em', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.4rem', marginBottom: '0.75rem' }}>
                  BIOMETRIC &amp; FACIAL RECOGNITION STATUS
                </h4>
                {viewCadetDossier.biometricTemplate ? (
                  <div
                    style={{
                      backgroundColor: 'var(--color-success-soft)',
                      border: '1px solid var(--color-success-border)',
                      borderRadius: '6px',
                      padding: '0.85rem 1rem',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.75rem',
                    }}
                  >
                    <CheckCircle2 size={22} style={{ color: 'var(--color-success)', flexShrink: 0 }} />
                    <div>
                      <div style={{ fontSize: '0.88rem', fontWeight: 700, color: 'var(--color-success)' }}>
                        BIOMETRIC ENROLLMENT METADATA RECORDED
                      </div>
                      <div style={{ fontSize: '0.78rem', color: 'var(--color-success)', marginTop: '0.15rem' }}>
                        Enrollment metadata is on record. Quality Score: {(viewCadetDossier.biometricTemplate.qualityScore * 100).toFixed(0)}%. Recorded: {new Date(viewCadetDossier.biometricTemplate.registeredAt).toLocaleDateString()}. Automated attendance remains unavailable.
                      </div>
                    </div>
                  </div>
                ) : (
                  <div
                    style={{
                      backgroundColor: 'var(--color-error-soft)',
                      border: '1px solid var(--color-error-border)',
                      borderRadius: '6px',
                      padding: '0.85rem 1rem',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.75rem',
                    }}
                  >
                    <X size={22} style={{ color: 'var(--color-error)', flexShrink: 0 }} />
                    <div>
                      <div style={{ fontSize: '0.88rem', fontWeight: 700, color: 'var(--color-error)' }}>
                        NO ENROLLMENT METADATA
                      </div>
                      <div style={{ fontSize: '0.78rem', color: 'var(--color-error)', marginTop: '0.15rem' }}>
                        Face enrollment is unavailable and is not required. Manual attendance remains the supported muster workflow.
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* NCC Enrollment Details / Prior Experience */}
              <div>
                <h4 style={{ fontSize: '0.85rem', color: 'var(--navy-primary)', letterSpacing: '0.05em', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.4rem', marginBottom: '0.75rem' }}>
                  PRIOR NCC EXPERIENCE &amp; CERTIFICATIONS
                </h4>
                <div
                  style={{
                    backgroundColor: 'var(--color-surface)',
                    border: '1px solid var(--color-border)',
                    borderRadius: '6px',
                    padding: '0.85rem 1rem',
                    fontSize: '0.85rem',
                    color: 'var(--navy-primary)',
                  }}
                >
                  {viewCadetDossier.enrollmentDetails || 'No prior NCC certifications or previous wing experience declared during enrollment.'}
                </div>
              </div>

              {/* Review History / Audit Trail (Phase 5) */}
              <div>
                <h4 style={{ fontSize: '0.85rem', color: 'var(--navy-primary)', letterSpacing: '0.05em', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.4rem', marginBottom: '0.75rem' }}>
                  MULTI-TIER REVIEW AUDIT TRAIL
                </h4>
                {viewCadetDossier.applicationReviews && viewCadetDossier.applicationReviews.length > 0 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                    {viewCadetDossier.applicationReviews.map((rev: any, idx: number) => (
                      <div
                        key={rev.id || idx}
                        style={{
                          backgroundColor: 'var(--color-background)',
                          border: '1px solid var(--color-border)',
                          borderRadius: '4px',
                          padding: '0.65rem 0.85rem',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          fontSize: '0.82rem',
                          flexWrap: 'wrap',
                          gap: '0.5rem',
                        }}
                      >
                        <div>
                          <strong>{rev.action}</strong> by <strong>{rev.reviewer?.fullName || 'Officer'}</strong> ({rev.reviewer?.role || 'COMMAND'})
                          {rev.remarks && <div style={{ color: 'var(--navy-text-muted)', fontSize: '0.78rem', marginTop: '0.2rem' }}>Remarks: "{rev.remarks}"</div>}
                        </div>
                        <span style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>
                          {new Date(rev.createdAt).toLocaleString()}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ fontSize: '0.82rem', color: 'var(--navy-text-muted)', fontStyle: 'italic' }}>
                    No officer reviews recorded yet. Application is currently pending initial scrutiny.
                  </div>
                )}
              </div>
              {role === 'ADMIN_ANO' && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.75rem', paddingTop: '0.25rem' }}>
                  <label style={{ display: 'grid', gap: '0.3rem', fontSize: '0.76rem', fontWeight: 700, color: 'var(--navy-primary)' }}>
                    OFFICIAL PLATOON ASSIGNMENT *
                    <select value={approvalInputs[viewCadetDossier.id]?.platoonName || ''} onChange={(e) => updateApprovalInput(viewCadetDossier.id, 'platoonName', e.target.value)} style={{ width: '100%', minHeight: 40, padding: '0.5rem', borderRadius: 4, border: '1px solid var(--navy-border)', font: 'inherit' }}>
                      <option value="">Select an official platoon</option>
                      {availablePlatoons.map((name) => <option key={name} value={name}>{name}{name === viewCadetDossier.requestedPlatoonName ? ' (requested preference)' : ''}</option>)}
                    </select>
                  </label>
                  <label style={{ display: 'grid', gap: '0.3rem', fontSize: '0.76rem', fontWeight: 700, color: 'var(--navy-primary)' }}>
                    ANO / ADMIN FINAL REMARKS *
                    <textarea rows={2} value={approvalInputs[viewCadetDossier.id]?.remarks || ''} onChange={(e) => updateApprovalInput(viewCadetDossier.id, 'remarks', e.target.value)} placeholder="Enter final sanction remarks" style={{ width: '100%', padding: '0.5rem', borderRadius: 4, border: '1px solid var(--navy-border)', font: 'inherit', resize: 'vertical' }} />
                  </label>
                </div>
              )}
            </div>

            {/* Modal Footer Actions */}
            <div
              style={{
                backgroundColor: 'var(--color-surface)',
                borderTop: '1px solid var(--color-border)',
                padding: '1rem 1.5rem',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '0.75rem',
              }}
            >
              <button
                type="button"
                onClick={() => setViewCadetDossier(null)}
                className="btn-secondary btn-sm"
              >
                Close Dossier
              </button>

              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                {role === 'ADMIN_ANO' ? (
                  <>
                    <button
                      onClick={() => void handleFinalApproval(viewCadetDossier)}
                      disabled={processingCadetId === viewCadetDossier.id}
                      className="btn-primary btn-sm"
                    >
                      {processingCadetId === viewCadetDossier.id ? 'Processing…' : 'Sanction & Commission (ACTIVE)'}
                    </button>
                    <button
                      onClick={() => setActionModal({ type: 'registration', item: viewCadetDossier, action: 'RETURN' })}
                      className="btn-secondary btn-sm"
                      style={{ color: 'var(--color-primary)', borderColor: 'var(--color-gold)' }}
                    >
                      Return Dossier
                    </button>
                    <button
                      onClick={() => setActionModal({ type: 'registration', item: viewCadetDossier, action: 'REJECT' })}
                      className="btn-secondary btn-sm"
                      style={{ color: 'var(--color-error)', borderColor: 'var(--color-error-border)' }}
                    >
                      Reject
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      onClick={() =>
                        setActionModal({
                          type: 'registration',
                          item: viewCadetDossier,
                          action: 'FORWARD',
                        })
                      }
                      className="btn-primary btn-sm"
                    >
                      {role === 'SENIOR' ? 'Forward to Platoon Senior' : 'Forward to ANO'}
                    </button>
                    <button
                      onClick={() => setActionModal({ type: 'registration', item: viewCadetDossier, action: 'RETURN' })}
                      className="btn-secondary btn-sm"
                      style={{ color: 'var(--color-primary)', borderColor: 'var(--color-gold)' }}
                    >
                      Return Dossier
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ApprovalCenterView;
