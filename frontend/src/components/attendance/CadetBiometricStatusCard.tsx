import React, { useCallback, useEffect, useState } from 'react';
import { Camera, CheckCircle2, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react';
import { safeApiFetch } from '../../utils/api';
import { FaceEnrollmentModal } from './FaceEnrollmentModal';

interface CadetBiometricStatusCardProps {
  role?: string;
  cadetId: string;
  cadetName: string;
  regimentalNumber?: string;
}

export const CadetBiometricStatusCard = React.memo(({ role = 'CADET', cadetId, cadetName, regimentalNumber = '' }: CadetBiometricStatusCardProps) => {
  const [statusData, setStatusData] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [showEnrollment, setShowEnrollment] = useState(false);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await safeApiFetch('/api/biometric/status');
      if (res.ok && res.data?.success) setStatusData(res.data);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleRecordConsent = async () => {
    if (!statusData?.policy) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await safeApiFetch('/api/biometric/consent', {
        method: 'POST',
        body: JSON.stringify({
          providerType: 'SUBJECT',
          policyVersion: statusData.policy.policyVersion,
          policyTextHash: statusData.policy.policyTextHash,
        }),
      });
      setFeedback(res.data?.message || (res.ok ? 'Consent recorded.' : 'Unable to record consent.'));
      await loadStatus();
    } finally {
      setSubmitting(false);
    }
  };

  const handleWithdrawConsent = async () => {
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await safeApiFetch('/api/biometric/enrollment', {
        method: 'DELETE',
        body: JSON.stringify({ reason: 'Cadet self-service consent withdrawal' }),
      });
      setFeedback(res.data?.message || (res.ok ? 'Consent withdrawn.' : 'Unable to withdraw consent.'));
      await loadStatus();
    } finally {
      setSubmitting(false);
    }
  };

  const handleEnrollmentClose = useCallback(() => {
    setShowEnrollment(false);
    void loadStatus();
  }, [loadStatus]);

  if (loading) {
    return (
      <div className="institutional-card">
        <p style={{ color: 'var(--navy-text-muted)', fontSize: '0.86rem' }}>Loading biometric consent & enrollment status...</p>
      </div>
    );
  }

  const enrollmentStatus = statusData?.enrollmentStatus || 'NOT_ENROLLED';
  const hasConsent = Boolean(statusData?.hasActiveConsent);
  const enrolledAt = statusData?.enrollment?.enrolledAt;
  const localReadiness = statusData?.localReadiness;
  const readinessLabel: Record<string, string> = {
    READY: 'Local volunteer mode ready; production remains disabled.',
    FLAG_OFF: 'Local biometric opt-in flags are off.',
    HOSTED_RUNTIME_BLOCKED: 'Local volunteer mode is blocked on hosted runtimes.',
    SERVICE_CONFIG_INVALID: 'Local face-service URL or shared-secret configuration is invalid.',
    FACE_SERVICE_UNREACHABLE: 'Local face service is unreachable.',
    MODEL_ARTIFACTS_NOT_CLEARED: 'Local model artifacts are not marked cleared for volunteer testing.',
    MODEL_MISSING: 'Local face-service models are missing or not ready.',
  };

  return (
    <div className="institutional-card" style={{ borderLeft: '4px solid var(--navy-primary)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '0.75rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <ShieldCheck size={20} style={{ color: 'var(--navy-primary)' }} />
          <div>
            <h4 style={{ margin: 0, fontSize: '1rem', color: 'var(--navy-primary)' }}>Optional Biometric Attendance &amp; Consent</h4>
            <div style={{ fontSize: '0.78rem', color: 'var(--navy-text-muted)' }}>
              Manual attendance remains available regardless of consent choice.
            </div>
          </div>
        </div>
        <span
          className="badge-institutional"
          style={{
            background: enrollmentStatus === 'ENROLLED' ? 'var(--color-success-soft)' : enrollmentStatus === 'REVOKED' ? 'var(--color-error-soft)' : 'var(--navy-badge-bg)',
            color: enrollmentStatus === 'ENROLLED' ? 'var(--color-success)' : enrollmentStatus === 'REVOKED' ? 'var(--color-error)' : 'var(--navy-primary)',
          }}
        >
          {enrollmentStatus}
        </span>
      </div>

      {statusData?.policy?.policyText && (
        <p style={{ fontSize: '0.82rem', lineHeight: 1.5, color: 'var(--navy-text-muted)', background: 'var(--white-surface)', padding: '0.75rem', borderRadius: '6px', border: '1px solid var(--white-border)' }}>
          {statusData.policy.policyText}
        </p>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.8rem', color: 'var(--navy-primary)', margin: '0.75rem 0' }}>
        <ShieldAlert size={16} />
        <span>
          Camera enrollment status: <strong>{localReadiness?.localVolunteerEnabled
            ? readinessLabel[localReadiness.reason] || 'Local readiness unavailable.'
            : readinessLabel[localReadiness?.reason] || 'Production biometric attendance remains disabled.'}</strong>
          {hasConsent && enrollmentStatus !== 'ENROLLED' && <span> Consent is recorded. You can enroll your own face here when local volunteer readiness is available.</span>}.
        </span>
      </div>

      <div role="status" aria-live="polite" style={{ margin: '0.65rem 0', fontSize: '0.9rem', fontWeight: 700 }}>
        Face attendance: {enrollmentStatus === 'ENROLLED'
          ? `Enrolled${enrolledAt ? ` · ${new Date(enrolledAt).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}` : ''}`
          : enrollmentStatus.replace(/_/g, ' ').toLowerCase()}
      </div>

      {feedback && (
        <div role="status" style={{ fontSize: '0.82rem', padding: '0.55rem 0.75rem', borderRadius: '6px', background: 'var(--navy-badge-bg)', color: 'var(--navy-primary)', marginBottom: '0.75rem' }}>
          {feedback}
        </div>
      )}

      {role === 'CADET' && (
        <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
          {!hasConsent && (
            <button type="button" disabled={submitting} onClick={handleRecordConsent} className="btn-primary btn-sm" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
              <CheckCircle2 size={14} /> Record Voluntary Consent Preference
            </button>
          )}
          {(hasConsent || enrollmentStatus !== 'NOT_ENROLLED') && enrollmentStatus !== 'REVOKED' && (
            <button type="button" disabled={submitting} onClick={handleWithdrawConsent} className="btn-secondary btn-sm" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', color: 'var(--color-error)', borderColor: 'var(--color-error)' }}>
              <Trash2 size={14} /> Withdraw Consent &amp; Clear Data
            </button>
          )}
          {hasConsent && enrollmentStatus !== 'ENROLLED' && localReadiness?.reason === 'READY' && (
            <button type="button" disabled={submitting} onClick={() => setShowEnrollment(true)} className="btn-primary btn-sm" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
              <Camera size={14} /> Enroll my face
            </button>
          )}
        </div>
      )}
      {showEnrollment && role === 'CADET' && (
        <FaceEnrollmentModal
          cadetId={cadetId}
          cadetName={cadetName}
          regimentalNumber={regimentalNumber}
          selfService
          onClose={handleEnrollmentClose}
        />
      )}
    </div>
  );
});

CadetBiometricStatusCard.displayName = 'CadetBiometricStatusCard';
