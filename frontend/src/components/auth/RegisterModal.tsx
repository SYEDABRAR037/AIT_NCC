import React, { useState } from 'react';
import { X, UserPlus, Shield, AlertCircle, CheckCircle2 } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useAccessibleDialog } from '../../hooks/useAccessibleDialog';
import { OTPVerification } from '../common/OTPVerification';
import { getApiBaseUrl } from '../../utils/api';
import './RegisterModal.css';

interface RegisterModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const RegisterModal: React.FC<RegisterModalProps> = ({ isOpen, onClose }) => {
  const { registerCadet, requestRegistrationOtp, verifyRegistrationOtp, resendAuthOtp } = useAuth();
  const [formData, setFormData] = useState({
    fullName: '',
    regimentalNumber: '',
    collegeRollNumber: '',
    email: '',
    phone: '',
    year: 'FE (1st Year)',
    branch: 'Computer Engineering',
    requestedPlatoonName: '',
    dateOfJoining: new Date().toISOString().split('T')[0],
    password: '',
    confirmPassword: '',
  });

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [emailProofId, setEmailProofId] = useState('');
  const [verifiedEmail, setVerifiedEmail] = useState(false);
  const [availablePlatoons, setAvailablePlatoons] = useState<string[]>([]);
  const [platoonsLoading, setPlatoonsLoading] = useState(false);
  const [platoonsError, setPlatoonsError] = useState('');
  const [activeOtp, setActiveOtp] = useState<{ channel: 'email'; id: string; destination: string; expiresAt: string; serverNow: string } | null>(null);
  const [otpError, setOtpError] = useState<string | null>(null);
  const [otpLoading, setOtpLoading] = useState(false);
  const [otpCooldown, setOtpCooldown] = useState(0);
  const [otpSeconds, setOtpSeconds] = useState(0);

  const resetFormState = () => {
    setFormData({
      fullName: '',
      regimentalNumber: '',
      collegeRollNumber: '',
      email: '',
      phone: '',
      year: 'FE (1st Year)',
      branch: 'Computer Engineering',
      requestedPlatoonName: '',
      dateOfJoining: new Date().toISOString().split('T')[0],
      password: '',
      confirmPassword: '',
    });
    setErrorMsg(null);
    setSuccessMsg(null);
    setEmailProofId(''); setVerifiedEmail(false); setActiveOtp(null);
  };

  const handleCloseModal = () => {
    resetFormState();
    onClose();
  };

  const dialogRef = useAccessibleDialog<HTMLDivElement>(isOpen, handleCloseModal);

  React.useEffect(() => {
    if (isOpen) {
      setErrorMsg(null);
      setSuccessMsg(null);
    }
  }, [isOpen, onClose]);

  // DEF-FIX: Moved above early return — Rules of Hooks require all hooks unconditionally.
  React.useEffect(() => {
    if (!activeOtp) return;
    const update = () => {
      const ttl = Math.max(0, Math.ceil((new Date(activeOtp.expiresAt).getTime() - new Date(activeOtp.serverNow).getTime()) / 1000));
      setOtpSeconds(ttl);
    };
    update();
    const timer = window.setInterval(() => setOtpSeconds((seconds) => Math.max(0, seconds - 1)), 1000);
    const cooldownTimer = window.setInterval(() => setOtpCooldown((seconds) => Math.max(0, seconds - 1)), 1000);
    return () => { window.clearInterval(timer); window.clearInterval(cooldownTimer); };
  }, [activeOtp?.expiresAt, activeOtp?.serverNow]);

  React.useEffect(() => {
    if (!isOpen) return;
    let active = true;
    setPlatoonsLoading(true);
    setPlatoonsError('');
    fetch(`${getApiBaseUrl()}/api/public/platoons`, { headers: { Accept: 'application/json' } })
      .then(async (response) => {
        const contentType = response.headers.get('content-type') || '';
        if (!response.ok || !contentType.includes('application/json')) throw new Error('Unable to load current platoon options.');
        return response.json();
      })
      .then((data) => {
        if (!active) return;
        const platoons = Array.isArray(data?.platoons) ? data.platoons.filter((name: unknown) => typeof name === 'string' && name.trim()) : [];
        setAvailablePlatoons(platoons);
        if (!platoons.length) setPlatoonsError('No platoon choices are available yet. Please contact NCC administration before continuing.');
      })
      .catch(() => { if (active) setPlatoonsError('We could not load the platoon choices. Please try again or contact NCC administration.'); })
      .finally(() => { if (active) setPlatoonsLoading(false); });
    return () => { active = false; };
  }, [isOpen]);

  // All hooks above — early return safe here (Rules of Hooks satisfied)
  if (!isOpen) return null;

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target;
    setFormData((old) => ({ ...old, [name]: value }));
    if (name === 'email') { setVerifiedEmail(false); setEmailProofId(''); if (activeOtp?.channel === 'email') setActiveOtp(null); }
  };

  const requestOtp = async () => {
    setOtpError(null); setOtpLoading(true);
    try {
      const result = await requestRegistrationOtp('email', formData.email, formData.fullName);
      if (!result.success) { setOtpError(result.message || 'Unable to send OTP. Please try again.'); return; }
      setActiveOtp({ channel: 'email', id: result.challengeId, destination: result.destination, expiresAt: result.expiresAt, serverNow: result.serverNow });
      setOtpCooldown(30);
    } catch { setOtpError('Could not reach the verification service. Check your connection and try again.'); }
    finally { setOtpLoading(false); }
  };

  const verifyOtp = async (otp: string) => {
    if (!activeOtp) return;
    setOtpError(null); setOtpLoading(true);
    try {
      const result = await verifyRegistrationOtp(activeOtp.channel, activeOtp.id, otp);
      if (!result.success) { setOtpError(result.message || 'Code verification failed.'); return; }
      setEmailProofId(activeOtp.id); setVerifiedEmail(true);
      setActiveOtp(null);
    } catch { setOtpError('Unable to verify code. Please try again.'); }
    finally { setOtpLoading(false); }
  };

  const resendOtp = async () => {
    if (!activeOtp) return false;
    setOtpError(null); setOtpLoading(true);
    try {
      const result = await resendAuthOtp(activeOtp.id, formData.fullName);
      if (!result.success) { setOtpError(result.message || 'Could not confirm OTP delivery. Please try again.'); return false; }
      setActiveOtp({ ...activeOtp, expiresAt: result.expiresAt, serverNow: result.serverNow });
      setOtpCooldown(30); return true;
    } catch { setOtpError('Could not reach the verification service. Check your connection and try again.'); return false; }
    finally { setOtpLoading(false); }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    if (formData.password !== formData.confirmPassword) {
      setErrorMsg('Password and Confirm Password must match.');
      return;
    }

    if (formData.password.length < 12 || !/[a-z]/.test(formData.password) || !/[A-Z]/.test(formData.password) || !/[0-9]/.test(formData.password) || !/[^A-Za-z0-9]/.test(formData.password)) {
      setErrorMsg('Use at least 12 characters with uppercase and lowercase letters, a number, and a symbol.');
      return;
    }


    if (!verifiedEmail || !emailProofId) {
      setErrorMsg('Verify your email before submitting.');
      return;
    }
    if (!formData.requestedPlatoonName) {
      setErrorMsg('Choose a requested platoon so the application can be routed to its authorized initial review panel.');
      return;
    }
    setSubmitting(true);
    try {
      // Keep the legacy staging API field while also sending the current
      // requested-platoon contract. Newer backends prefer requestedPlatoonName;
      // the staging backend still reads `platoon`.
      const payload = {
        ...formData,
        platoon: formData.requestedPlatoonName,
        emailChallengeId: emailProofId,
      };
      const res = await registerCadet(payload);
      if (res.success) {
        setSuccessMsg(res.message || 'Registration submitted. Your application is under review.');
      } else {
        setErrorMsg(res.message || 'Registration failed. Please check the entered fields.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="register-modal-title"
      tabIndex={-1}
      className="register-modal-overlay"
      onClick={onClose}
    >
      <div
        className="register-modal-card"
        style={{
          backgroundColor: 'var(--white-pure)',
          width: '100%',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="register-modal-header">
          <div className="register-modal-title-group">
            <Shield size={20} />
            <h3 id="register-modal-title">Cadet registration</h3>
          </div>
          <button
            onClick={handleCloseModal}
            className="register-modal-close"
            aria-label="Close Registration"
          >
            <X size={20} />
          </button>
        </div>

        {/* Scrollable Form Content */}
        <div className="register-modal-content">
          {/* Success Banner */}
          {successMsg && (
            <div
              role="status"
              aria-live="polite"
              style={{
                backgroundColor: 'var(--color-success-soft)',
                border: '1px solid var(--color-success)',
                color: 'var(--color-success)',
                padding: '1rem',
                borderRadius: '4px',
                fontSize: '0.9rem',
                marginBottom: '1.25rem',
                display: 'flex',
                alignItems: 'flex-start',
                gap: '0.75rem',
              }}
            >
              <CheckCircle2 size={20} style={{ flexShrink: 0, marginTop: '2px' }} />
              <div>
                <strong style={{ display: 'block', fontSize: '0.95rem', marginBottom: '0.25rem' }}>
                  CADET APPLICATION FILED
                </strong>
                <span>{successMsg}</span>
                <div style={{ marginTop: '0.5rem', fontSize: '0.8rem', color: 'var(--color-success)' }}>
                  Your account status is currently <strong>UNDER_REVIEW</strong>. A Senior Cadet or Platoon Senior may recommend a decision; ANO/Admin makes the final enrollment decision.
                </div>
              </div>
            </div>
          )}

          {/* Error Banner */}
          {errorMsg && (
            <div
              role="alert"
              aria-live="assertive"
              style={{
                backgroundColor: 'var(--color-error-soft)',
                border: '1px solid var(--color-error)',
                color: 'var(--color-error)',
                padding: '0.85rem 1rem',
                borderRadius: '4px',
                fontSize: '0.85rem',
                marginBottom: '1.25rem',
                display: 'flex',
                alignItems: 'center',
                gap: '0.5rem',
              }}
            >
              <AlertCircle size={18} style={{ flexShrink: 0 }} />
              <span>{errorMsg}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} aria-busy={submitting} className="register-form">
            {/* Identity */}
            <section className="register-section" aria-labelledby="register-personal-heading">
              <h4 id="register-personal-heading">Personal information</h4>
              <div className="register-grid register-grid--three">
              <div className="register-field">
                <label className="register-label" htmlFor="register-field-1">
                  FULL NAME (AS PER COLLEGE ID) *
                </label>
                <input id="register-field-1"
                  type="text"
                  name="fullName"
                  required
                  placeholder="e.g. Vikramaditya Rathore"
                  value={formData.fullName}
                  onChange={handleChange}
                  className="register-control"
                />
              </div>

              <div className="register-field">
                <label className="register-label" htmlFor="register-field-2">
                  REGIMENTAL NUMBER *
                </label>
                <input id="register-field-2"
                  type="text"
                  name="regimentalNumber"
                  required
                  placeholder="e.g. MH26SDA109999"
                  value={formData.regimentalNumber}
                  onChange={handleChange}
                  className="register-control"
                />
              </div>

              <div className="register-field">
                <label className="register-label" htmlFor="register-field-3">
                  COLLEGE ROLL NUMBER *
                </label>
                <input id="register-field-3"
                  type="text"
                  name="collegeRollNumber"
                  required
                  placeholder="e.g. 261099"
                  value={formData.collegeRollNumber}
                  onChange={handleChange}
                  className="register-control"
                />
              </div>
            </div>
            </section>

            {/* Contact */}
            <section className="register-section" aria-labelledby="register-contact-heading">
              <h4 id="register-contact-heading">Contact information</h4>
              <div className="register-grid register-grid--three">
              <div className="register-field">
                <label className="register-label" htmlFor="register-field-4">
                  OFFICIAL EMAIL *
                </label>
                <input id="register-field-4"
                  type="email"
                  name="email"
                  required
                  placeholder="cadet@aitpune.edu.in"
                  value={formData.email}
                  onChange={handleChange}
                  className="register-control"
                />
                <button type="button" disabled={!formData.email || otpLoading || verifiedEmail} onClick={requestOtp} className="btn-secondary register-verify-email">
                  {verifiedEmail ? '✓ Email Verified' : 'Verify Email'}
                </button>
              </div>

              <div className="register-field">
                <label className="register-label" htmlFor="register-field-5">
                  MOBILE NUMBER *
                </label>
                <input id="register-field-5"
                  type="tel"
                  name="phone"
                  required
                  placeholder="+91 98765 43210"
                  value={formData.phone}
                  onChange={handleChange}
                  className="register-control"
                />
              </div>

              <div className="register-field">
                <label className="register-label" htmlFor="register-field-6">
                  DATE OF JOINING
                </label>
                <input id="register-field-6"
                  type="date"
                  name="dateOfJoining"
                  value={formData.dateOfJoining}
                  onChange={handleChange}
                  className="register-control"
                />
              </div>
            </div>

            <div className="register-email-verification">
            {activeOtp && (
              <OTPVerification
                key={`${activeOtp.id}-${activeOtp.expiresAt}`}
                destination={activeOtp.destination}
                embedded
                heading="Verify Email"
                instruction={`Enter the 6-digit code sent to ${activeOtp.destination}.`}
                expiresInSeconds={otpSeconds}
                verifyDisabled={otpSeconds <= 0}
                onVerify={verifyOtp}
                onResend={resendOtp}
                loading={otpLoading}
                error={otpError}
                cooldown={otpCooldown}
              />
            )}
            {otpError && !activeOtp && <p role="alert" className="register-inline-error">{otpError}</p>}
            <p aria-live="polite" className={verifiedEmail ? 'register-email-status is-verified' : 'register-email-status'}>
              {verifiedEmail ? '✓ Email verified' : 'Email verification required.'}
            </p>
            </div>
            </section>

            {/* Academic & Branch Allocation */}
            <section className="register-section" aria-labelledby="register-academic-heading">
              <h4 id="register-academic-heading">Academic information</h4>
              <div className="register-grid register-grid--three">
              <div className="register-field">
                <label className="register-label" htmlFor="register-platoon-request">
                  REQUESTED PLATOON *
                </label>
                <select
                  id="register-platoon-request"
                  name="requestedPlatoonName"
                  required
                  value={formData.requestedPlatoonName}
                  onChange={handleChange}
                  disabled={platoonsLoading || availablePlatoons.length === 0}
                  className="register-control"
                >
                  <option value="">{platoonsLoading ? 'Loading platoon choices…' : 'Select a requested platoon'}</option>
                  {availablePlatoons.map((name) => <option key={name} value={name}>{name}</option>)}
                </select>
                <small className="register-field-hint">A requested platoon helps route your application. ANO/Admin assigns your official platoon after approval.</small>
                {platoonsError && <p role="alert" className="register-inline-error">{platoonsError}</p>}
              </div>
              <div className="register-field">
                <label className="register-label" htmlFor="register-field-7">
                  ACADEMIC YEAR *
                </label>
                <select id="register-field-7"
                  name="year"
                  value={formData.year}
                  onChange={handleChange}
                  className="register-control"
                >
                  <option value="FE (1st Year)">FE (1st Year)</option>
                  <option value="SE (2nd Year)">SE (2nd Year)</option>
                  <option value="TE (3rd Year)">TE (3rd Year)</option>
                  <option value="BE (4th Year)">BE (4th Year)</option>
                </select>
              </div>

              <div className="register-field">
                <label className="register-label" htmlFor="register-field-8">
                  ENGINEERING BRANCH *
                </label>
                <select id="register-field-8"
                  name="branch"
                  value={formData.branch}
                  onChange={handleChange}
                  className="register-control"
                >
                  <option value="Computer Engineering">Computer Engineering</option>
                  <option value="Information Technology">Information Technology</option>
                  <option value="Electronics & Telecommunication">Electronics & Telecommunication</option>
                  <option value="Mechanical Engineering">Mechanical Engineering</option>
                  <option value="Robotics & Automation">Robotics & Automation</option>
                </select>
              </div>
            </div>
            </section>

            {/* Password */}
            <section className="register-section" aria-labelledby="register-security-heading">
              <h4 id="register-security-heading">Account security</h4>
              <div className="register-grid register-grid--two">
              <div className="register-field">
                <label className="register-label" htmlFor="register-field-11">
                  ACCOUNT PASSWORD *
                </label>
                <input id="register-field-11"
                  type="password"
                  name="password"
                  minLength={12}
                  maxLength={72}
                  required
                  placeholder="••••••••••••"
                  value={formData.password}
                  onChange={handleChange}
                  className="register-control"
                />
              </div>

              <div className="register-field">
                <label className="register-label" htmlFor="register-field-12">
                  CONFIRM PASSWORD *
                </label>
                <input id="register-field-12"
                  type="password"
                  name="confirmPassword"
                  minLength={12}
                  maxLength={72}
                  required
                  placeholder="••••••••••••"
                  value={formData.confirmPassword}
                  onChange={handleChange}
                  className="register-control"
                />
              </div>
            </div>
            </section>

            <div className="register-form-actions">
              <button type="button" className="btn-secondary" onClick={handleCloseModal}>
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !verifiedEmail}
                className="btn-primary"
                style={{
                  opacity: !verifiedEmail ? 0.65 : 1,
                  cursor: !verifiedEmail ? 'not-allowed' : 'pointer',
                }}
                title={!verifiedEmail ? 'Verify your email before submitting' : ''}
              >
                <UserPlus size={16} />
                <span>{submitting ? 'SUBMITTING APPLICATION...' : 'SUBMIT APPLICATION'}</span>
              </button>
            </div>
            <p className="register-login-link">
              Already registered? <a href="/login">Go to login</a>.
            </p>
          </form>
        </div>
      </div>
    </div>
  );
};
