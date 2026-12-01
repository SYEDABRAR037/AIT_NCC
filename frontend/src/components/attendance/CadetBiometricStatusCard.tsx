import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react';
import { safeApiFetch } from '../../utils/api';

interface CadetBiometricStatusCardProps {
  role?: string;
}

export const CadetBiometricStatusCard: React.FC<CadetBiometricStatusCardProps> = ({ role = 'CADET' }) => {
  const [statusData, setStatusData] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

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

  if (loading) {
    return (
      <div className="institutional-card">
        <p style={{ color: 'var(--navy-text-muted)', fontSize: '0.86rem' }}>Loading biometric consent & enrollment status...</p>
      </div>
    );
  }

  const enrollmentStatus = statusData?.enrollmentStatus || 'NOT_ENROLLED';
  const hasConsent = Boolean(statusData?.hasActiveConsent);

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
          Camera enrollment status: <strong>{statusData?.providerCleared ? 'Provider Cleared' : 'Disabled pending biometric model & PAD clearance'}</strong>.
        </span>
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
        </div>
      )}
    </div>
  );
};
