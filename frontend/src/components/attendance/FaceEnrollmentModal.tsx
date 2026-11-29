import React from 'react';
import { ScanFace, ShieldAlert, X } from 'lucide-react';

interface FaceEnrollmentModalProps {
  cadet: {
    id: string;
    fullName: string;
    regimentalNumber: string;
    platoonName?: string;
  };
  // Kept to preserve the existing caller contract; this availability view does
  // not use credentials or call the enrollment API.
  token: string;
  onClose: () => void;
  onEnrolled: () => void;
}

export const FaceEnrollmentModal: React.FC<FaceEnrollmentModalProps> = ({ cadet, onClose }) => (
  <div className="face-enrollment-backdrop" onMouseDown={(event) => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <section
      className="face-enrollment-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="face-enrollment-title"
      aria-describedby="face-enrollment-availability-message"
    >
      <header className="face-enrollment-header">
        <div>
          <span className="face-enrollment-eyebrow">BIOMETRIC ENROLLMENT</span>
          <h2 id="face-enrollment-title">Face Enrollment</h2>
          <p>{cadet.fullName} <span aria-hidden="true">·</span> {cadet.regimentalNumber}</p>
        </div>
        <button type="button" className="face-enrollment-close" onClick={onClose} aria-label="Close face enrollment">
          <X size={20} />
        </button>
      </header>

      <div className="face-enrollment-content">
        <div className="face-scanner-stage" aria-hidden="true">
          <div className="face-scanner-orbit face-scanner-orbit-outer" />
          <div className="face-scanner-orbit face-scanner-orbit-inner" />
          <div className="face-scanner-circle">
            <div className="face-scanner-grid" />
            <ScanFace className="face-scanner-icon" strokeWidth={1.15} />
            <span className="face-scanner-corner face-scanner-corner-tl" />
            <span className="face-scanner-corner face-scanner-corner-tr" />
            <span className="face-scanner-corner face-scanner-corner-bl" />
            <span className="face-scanner-corner face-scanner-corner-br" />
          </div>
          <span className="face-scanner-state"><span /> Biometric capture disabled</span>
        </div>

        <div className="face-enrollment-notice" id="face-enrollment-availability-message" role="status">
          <span className="face-enrollment-notice-icon"><ShieldAlert size={19} /></span>
          <div>
            <h3>Biometric enrollment is currently unavailable pending security and model clearance.</h3>
            <p>
              Camera access remains off. No face image or biometric template is captured, processed, submitted, or saved.
              Cadet consent will be required before any future camera use.
            </p>
          </div>
        </div>

        <p className="face-enrollment-guidance">
          Manual attendance remains available. Enrollment can be reconsidered when a secure provider and storage design pass technical clearance.
        </p>
        <div className="face-enrollment-footer">
          <button type="button" className="btn-primary face-enrollment-dismiss" onClick={onClose}>Close</button>
        </div>
      </div>
    </section>
  </div>
);
