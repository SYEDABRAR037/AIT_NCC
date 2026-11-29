import React from 'react';
import { UserCheck, ArrowRight, LogIn } from 'lucide-react';

interface JoinNCCProps {
  onOpenRegister: () => void;
  onOpenLogin: () => void;
  previewMode?: boolean;
}

export const JoinNCC: React.FC<JoinNCCProps> = ({ onOpenRegister, onOpenLogin, previewMode = false }) => {
  const steps = [
    {
      step: '01',
      title: 'Digital Application',
      desc: 'Submit your college details and engineering branch.',
    },
    {
      step: '02',
      title: 'Physical & Medical Test',
      desc: 'Physical fitness screening (1.6 km run, push-ups, chin-ups) and institutional medical certificate validation.',
    },
    {
      step: '03',
      title: 'Biometric Enrollment (Unavailable)',
      desc: 'Biometric enrollment is currently unavailable pending security and model clearance.',
    },
    {
      step: '04',
      title: 'Command Sanction',
      desc: 'Hierarchical review through Senior Cadet, Platoon Senior, and final sanction by Associate NCC Officer (ANO).',
    },
  ];
  const visibleSteps = previewMode
    ? steps.filter((item) => item.step !== '03')
      .map((item, index) => ({ ...item, step: String(index + 1).padStart(2, '0') }))
    : steps;

  return (
    <section id="join" className="section-py" style={{ backgroundColor: 'var(--color-surface)' }} aria-label="Join NCC Enrollment Steps">
      <div className="container">
        <div className="section-header" style={{ textAlign: 'center', marginBottom: '3rem' }}>
          <span className="sub-title" style={{ color: 'var(--color-accent)', fontWeight: 700 }}>
            <UserCheck size={16} />
            ENROLLMENT
          </span>
          <h2 className="cinzel-title" style={{ fontSize: '2.25rem', color: 'var(--color-primary)', margin: '0.5rem 0' }}>
            How to Join the AIT NCC Detachment
          </h2>
          <p className="description" style={{ maxWidth: '680px', margin: '0 auto', color: 'var(--color-text-secondary)' }}>
            Enrollment is open to first and second year undergraduate engineering students
            at Army Institute of Technology, Pune (2 Maharashtra Battalion NCC).
          </p>
        </div>

        <div className="grid-4" style={{ marginBottom: '3rem', gap: '1.25rem' }}>
          {visibleSteps.map((item) => (
            <div
              key={item.step}
              style={{
                background: 'var(--color-background)',
                border: '1px solid var(--color-border)',
                borderRadius: '12px',
                padding: '1.75rem 1.25rem',
                boxShadow: '0 4px 15px rgba(7, 26, 51, 0.04)',
                position: 'relative',
              }}
            >
              <div
                style={{
                  fontSize: '2.25rem',
                  fontWeight: 900,
                  color: 'var(--color-accent)',
                  opacity: 0.25,
                  lineHeight: 1,
                  marginBottom: '0.75rem',
                  fontFamily: 'monospace',
                }}
              >
                {item.step}
              </div>
              <h3 style={{ fontSize: '1.1rem', color: 'var(--color-primary)', fontWeight: 700, marginBottom: '0.5rem' }}>
                {item.title}
              </h3>
              <p style={{ fontSize: '0.86rem', lineHeight: '1.6', color: 'var(--color-text-secondary)', margin: 0 }}>
                {item.desc}
              </p>
            </div>
          ))}
        </div>

        {previewMode ? (
          <div role="note" className="institutional-card" style={{ textAlign: 'center' }}>
            Registration and account access are disabled in this public preview.
          </div>
        ) : (
        /* Primary CTA Card (Matching Reference Section 26) */
        <div
          style={{
            backgroundColor: 'var(--color-primary)',
            color: 'var(--color-background)',
            borderRadius: '16px',
            padding: '3rem 2.5rem',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '2rem',
            boxShadow: '0 15px 35px rgba(7, 26, 51, 0.25)',
            border: '1px solid rgba(255, 255, 255, 0.1)',
          }}
        >
          <div style={{ maxWidth: '680px' }}>
            <span style={{ fontSize: '0.8rem', fontWeight: 800, color: 'var(--color-info-border)', letterSpacing: '0.12em', textTransform: 'uppercase' }}>
              JOIN THE CADET CORPS
            </span>
            <h3 style={{ color: 'var(--color-background)', fontSize: '1.85rem', fontWeight: 800, margin: '0.4rem 0 0.75rem' }}>
              Ready to Join NCC?
            </h3>
            <p style={{ color: 'var(--color-border)', fontSize: '0.98rem', lineHeight: '1.6', margin: 0 }}>
              Register to join AIT NCC.
            </p>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
            <button
              onClick={onOpenRegister}
              style={{
                background: 'var(--color-background)',
                color: 'var(--color-primary)',
                border: 'none',
                borderRadius: '50px',
                padding: '12px 28px',
                fontSize: '0.95rem',
                fontWeight: 700,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '0.5rem',
                boxShadow: '0 4px 15px rgba(0, 0, 0, 0.2)',
                transition: 'all 0.2s ease',
              }}
            >
              <span>Register as Cadet</span>
              <ArrowRight size={17} />
            </button>

            <button
              onClick={onOpenLogin}
              style={{
                background: 'transparent',
                color: 'var(--color-background)',
                border: '1px solid rgba(255, 255, 255, 0.45)',
                borderRadius: '50px',
                padding: '12px 26px',
                fontSize: '0.95rem',
                fontWeight: 600,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '0.5rem',
                transition: 'all 0.2s ease',
              }}
            >
              <LogIn size={16} />
              <span>Login</span>
            </button>
          </div>
        </div>
        )}
      </div>
    </section>
  );
};
