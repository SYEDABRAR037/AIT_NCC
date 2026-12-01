import React, { useCallback, useEffect, useId, useState } from 'react';
import { Eye, EyeOff, KeyRound, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { safeApiFetch } from '../../utils/api';
import { useAuth } from '../../context/AuthContext';

type AuthSession = { id: string; createdAt: string; expiresAt: string; current: boolean };

const PasswordField: React.FC<{
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: string;
  describedBy?: string;
  minLength?: number;
  maxLength?: number;
}> = ({ label, value, onChange, autoComplete, describedBy, minLength, maxLength }) => {
  const [visible, setVisible] = useState(false);
  const inputId = useId();
  return (
    <div className="security-field">
      <label className="security-field-label" htmlFor={inputId}>{label}</label>
      <span className="security-password-control">
        <input
          id={inputId}
          type={visible ? 'text' : 'password'}
          autoComplete={autoComplete}
          required
          minLength={minLength}
          maxLength={maxLength}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-describedby={describedBy}
        />
        <button
          type="button"
          className="security-password-toggle"
          onClick={() => setVisible((shown) => !shown)}
          aria-label={`${visible ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
          aria-pressed={visible}
        >
          {visible ? <EyeOff size={18} /> : <Eye size={18} />}
        </button>
      </span>
    </div>
  );
};

export const AccountSecurityView: React.FC = () => {
  const auth = useAuth();
  const [sessions, setSessions] = useState<AuthSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const loadSessions = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const { ok, data } = await safeApiFetch('/api/auth/sessions');
      if (!ok || !data?.success) throw new Error(data?.message || 'Could not load sessions.');
      setSessions(data.sessions || []);
    } catch (reason: any) {
      setError(reason?.message || 'Could not load sessions.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadSessions(); }, [loadSessions]);

  const revokeSession = async (session: AuthSession) => {
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const { ok, data } = await safeApiFetch(`/api/auth/sessions/${encodeURIComponent(session.id)}`, { method: 'DELETE' });
      if (!ok || !data?.success) throw new Error(data?.message || 'Could not revoke session.');
      if (session.current) { await auth.logout(); return; }
      setMessage('Session revoked.');
      await loadSessions();
    } catch (reason: any) {
      setError(reason?.message || 'Could not revoke session.');
    } finally {
      setSaving(false);
    }
  };

  const revokeAll = async () => {
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const { ok, data } = await safeApiFetch('/api/auth/sessions/revoke-all', { method: 'POST' });
      if (!ok || !data?.success) throw new Error(data?.message || 'Could not revoke sessions.');
      await auth.logout();
    } catch (reason: any) {
      setError(reason?.message || 'Could not revoke sessions.');
      setSaving(false);
    }
  };

  const requirements = [
    { label: 'At least 12 characters', valid: newPassword.length >= 12 },
    { label: 'One uppercase letter', valid: /[A-Z]/.test(newPassword) },
    { label: 'One lowercase letter', valid: /[a-z]/.test(newPassword) },
    { label: 'One number', valid: /[0-9]/.test(newPassword) },
    { label: 'One symbol', valid: /[^A-Za-z0-9]/.test(newPassword) },
  ];
  const passwordMatches = confirmPassword.length > 0 && newPassword === confirmPassword;
  const passwordMismatch = confirmPassword.length > 0 && newPassword !== confirmPassword;

  const changePassword = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    setMessage('');
    if (newPassword !== confirmPassword) { setError('New password and confirmation do not match.'); return; }
    if (requirements.some((requirement) => !requirement.valid)) {
      setError('Use at least 12 characters with uppercase and lowercase letters, a number, and a symbol.');
      return;
    }
    setSaving(true);
    try {
      const { ok, data } = await safeApiFetch('/api/auth/password/change', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      if (!ok || !data?.success) throw new Error(data?.message || 'Could not change password.');
      setMessage('Password changed. You are being signed out of all sessions.');
      await auth.logout();
    } catch (reason: any) {
      setError(reason?.message || 'Could not change password.');
      setSaving(false);
    }
  };

  return (
    <div className="account-security-view">
      <header className="security-page-heading">
        <span className="security-heading-icon"><ShieldCheck size={22} /></span>
        <div>
          <h2>Account Security</h2>
          <p>Manage your signed-in sessions and password.</p>
        </div>
      </header>

      {error && <p className="security-feedback security-feedback-error" role="alert">{error}</p>}
      {message && <p className="security-feedback security-feedback-success" role="status">{message}</p>}

      <section className="institutional-card security-card" aria-labelledby="active-sessions-heading">
        <div className="security-card-heading">
          <div>
            <h3 id="active-sessions-heading">Active Sessions</h3>
            <p>Review signed-in devices and revoke access you no longer recognize.</p>
          </div>
          <button type="button" className="btn-secondary security-refresh-button" onClick={() => void loadSessions()} disabled={loading}>
            <RefreshCw size={15} className={loading ? 'security-refresh-spinning' : ''} />
            {loading ? 'Refreshing…' : 'Refresh Sessions'}
          </button>
        </div>
        {loading ? <p className="security-empty-state">Loading sessions…</p> : sessions.length ? (
          <div className="security-session-list">
            {sessions.map((session) => (
              <article key={session.id} className="security-session-row">
                <div className="security-session-device">
                  <span className="security-session-indicator" aria-hidden="true" />
                  <div>
                    <strong>{session.current ? 'This Device' : 'Signed-in Session'}</strong>
                    {session.current && <span className="security-current-badge">Current</span>}
                    <div className="security-session-dates">
                      <span><b>Started</b> {new Date(session.createdAt).toLocaleString()}</span>
                      <span><b>Expires</b> {new Date(session.expiresAt).toLocaleString()}</span>
                    </div>
                  </div>
                </div>
                <button type="button" className="btn-secondary security-revoke-button" disabled={saving} onClick={() => void revokeSession(session)}>
                  <Trash2 size={14} /> Revoke
                </button>
              </article>
            ))}
            <button type="button" className="security-revoke-all" disabled={saving} onClick={() => void revokeAll()}>
              Sign out all devices
            </button>
          </div>
        ) : <p className="security-empty-state">No active sessions were returned.</p>}
      </section>

      <section className="institutional-card security-card" aria-labelledby="change-password-heading">
        <div className="security-card-heading security-password-heading">
          <div className="security-heading-icon"><KeyRound size={20} /></div>
          <div>
            <h3 id="change-password-heading">Change Password</h3>
            <p>Update your password to keep your account secure.</p>
          </div>
        </div>
        <form onSubmit={changePassword} className="security-password-form">
          <PasswordField label="Current Password" autoComplete="current-password" value={currentPassword} onChange={setCurrentPassword} />
          <PasswordField label="New Password" autoComplete="new-password" value={newPassword} onChange={setNewPassword} describedBy="security-password-rules" minLength={12} maxLength={72} />
          <ul className="security-password-rules" id="security-password-rules" aria-label="Password requirements">
            {requirements.map((requirement) => (
              <li key={requirement.label} className={requirement.valid ? 'is-valid' : ''}>
                <span aria-hidden="true">{requirement.valid ? '✓' : '•'}</span>{requirement.label}
              </li>
            ))}
          </ul>
          <PasswordField label="Confirm New Password" autoComplete="new-password" value={confirmPassword} onChange={setConfirmPassword} minLength={12} maxLength={72} />
          {passwordMismatch && <p className="security-inline-validation is-invalid" role="alert">Passwords do not match.</p>}
          {passwordMatches && <p className="security-inline-validation is-valid" role="status">Passwords match.</p>}
          <button type="submit" className="btn-primary security-change-password-button" disabled={saving}>
            {saving ? 'Updating Password…' : 'Change Password & Sign Out Everywhere'}
          </button>
          <p className="security-signout-note">Changing your password signs out your active sessions.</p>
        </form>
      </section>
    </div>
  );
};
