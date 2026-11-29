import React, { useEffect, useRef } from 'react';
import { ShieldAlert, X } from 'lucide-react';

interface FaceEnrollmentModalProps {
  onClose: () => void;
}

export const FaceEnrollmentModal: React.FC<FaceEnrollmentModalProps> = ({ onClose }) => {
  const dialogRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeButtonRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }

      if (event.key !== 'Tab' || !dialogRef.current) return;
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLButtonElement>('button:not([disabled])'));
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      previouslyFocused?.focus();
    };
  }, [onClose]);

  return (
    <div
      className="modal-backdrop face-enrollment-backdrop"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <section
        ref={dialogRef}
        className="institutional-modal-card face-enrollment-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="face-enrollment-title"
        aria-describedby="face-enrollment-availability-message"
        tabIndex={-1}
      >
        <header className="face-enrollment-header">
          <div className="face-enrollment-title-group">
            <span className="face-enrollment-icon" aria-hidden="true"><ShieldAlert size={22} /></span>
            <div>
              <span className="face-enrollment-eyebrow">BIOMETRIC ENROLLMENT</span>
              <h2 id="face-enrollment-title">Biometric Enrollment Unavailable</h2>
            </div>
          </div>
          <button ref={closeButtonRef} type="button" className="face-enrollment-close" onClick={onClose} aria-label="Close biometric enrollment information">
            <X size={19} />
          </button>
        </header>

        <div className="face-enrollment-content">
          <div className="face-enrollment-status" role="status">
            <span className="face-enrollment-status-dot" aria-hidden="true" />
            Enrollment is unavailable
          </div>

          <div className="face-enrollment-notice" id="face-enrollment-availability-message">
            <h3>Security and model clearance are pending.</h3>
            <p>
              Camera access remains off. This application does not request camera permission, capture images or descriptors,
              or send or store biometric data.
            </p>
          </div>

          <p className="face-enrollment-guidance">
            Manual attendance remains available. Enrollment can be reconsidered only after a secure provider and storage design pass technical clearance.
          </p>

          <footer className="face-enrollment-footer">
            <button type="button" className="btn-primary face-enrollment-dismiss" onClick={onClose}>Close</button>
          </footer>
        </div>
      </section>
    </div>
  );
};
