import React, { useEffect, useRef, useState } from 'react';
import { Camera, ShieldAlert, X } from 'lucide-react';
import { getAuthToken, resolveApiUrl } from '../../utils/api';
import { isLocalVolunteerUiEnabled } from '../../utils/localBiometricReadiness.mjs';
import { localCameraContextError, localCameraErrorMessage } from '../../utils/localCameraErrors.mjs';

interface FaceEnrollmentModalProps { cadetId: string; cadetName: string; regimentalNumber: string; onClose: () => void }

const localVolunteerUiEnabled = isLocalVolunteerUiEnabled({
  development: import.meta.env.DEV,
  flag: import.meta.env.VITE_LOCAL_BIOMETRIC_VOLUNTEER_MODE,
  hostname: typeof window !== 'undefined' ? window.location.hostname : '',
});

const readinessMessages: Record<string, string> = {
  READY: 'Local face service and model are ready for volunteer testing. Production remains disabled.',
  FLAG_OFF: 'The local biometric opt-in flags are off.',
  HOSTED_RUNTIME_BLOCKED: 'Local volunteer enrollment is blocked on hosted runtimes.',
  SERVICE_CONFIG_INVALID: 'Local face-service URL or secret configuration is invalid.',
  FACE_SERVICE_UNREACHABLE: 'The backend cannot reach the local face service.',
  MODEL_ARTIFACTS_NOT_CLEARED: 'Local model artifacts are not marked cleared for volunteer testing.',
  MODEL_MISSING: 'The local face service is running, but one or more model files are missing or not ready.',
};
const ENROLLMENT_POSES = [
  { key: 'FRONT', label: 'Look straight ahead' },
  { key: 'LEFT', label: 'Turn slightly left' },
  { key: 'RIGHT', label: 'Turn slightly right' },
  { key: 'UP', label: 'Tilt your chin slightly up' },
  { key: 'DOWN', label: 'Tilt your chin slightly down' },
] as const;
const sampleRejection = (reason: string) => ({
  FACE_TOO_DARK: 'Too dark: move to brighter, even lighting.',
  FACE_TOO_FAR: 'Too far: move closer until your face fills more of the circle.',
  FACE_BLURRY: 'Blurry: hold still and wait for the camera to focus.',
  FACE_TOO_BRIGHT: 'Too bright: move away from direct light or glare.',
  LIVENESS_FAILED: 'Liveness failed: remain still and try again in person.',
  MULTIPLE_FACES: 'Multiple faces: make sure only the cadet is visible.',
  NO_FACE: 'No face detected: center the face in the circle.',
  MODEL_UNAVAILABLE: 'The local model is unavailable; check the face service and model files.',
  FACE_SERVICE_UNAVAILABLE: 'The face service is unavailable; check its local health status.',
}[reason] || `Sample not accepted (${reason}). Follow the pose prompt and try again.`);

export const FaceEnrollmentModal: React.FC<FaceEnrollmentModalProps> = ({ cadetId, cadetName, regimentalNumber, onClose }) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [statusData, setStatusData] = useState<any>(null);
  const [streamReady, setStreamReady] = useState(false);
  const [previewReady, setPreviewReady] = useState(false);
  const [previewOnly, setPreviewOnly] = useState(false);
  const [samples, setSamples] = useState<Blob[]>([]);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [captureStarted, setCaptureStarted] = useState(false);
  const hasConsent = Boolean(statusData?.hasActiveConsent);
  const localServiceReady = statusData?.localReadiness?.reason === 'READY';

  useEffect(() => {
    let active = true;
    void fetch(resolveApiUrl(`/api/biometric/status?cadetId=${encodeURIComponent(cadetId)}`), {
      headers: { Authorization: `Bearer ${getAuthToken() || ''}` },
    }).then((response) => response.json()).then((data) => { if (active) setStatusData(data); })
      .catch(() => { if (active) setFeedback('Unable to load this cadet’s consent status.'); });
    return () => {
      active = false;
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    };
  }, [cadetId]);

  useEffect(() => {
    if (!captureStarted || previewOnly || !previewReady || !hasConsent || !localServiceReady || samples.length >= ENROLLMENT_POSES.length) return;
    let active = true;
    let timer: number | undefined;
    const analyzeCurrentFrame = async () => {
      const video = videoRef.current;
      if (!active || !video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight) {
        timer = window.setTimeout(analyzeCurrentFrame, 400);
        return;
      }
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      const context = canvas.getContext('2d');
      if (!context) { setFeedback('Camera frame analysis is unavailable in this browser.'); return; }
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      try {
        const frame = await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Could not read a camera frame.')), 'image/jpeg', 0.88));
        const form = new FormData(); form.set('cadetId', cadetId); form.set('frame', frame, 'enrollment-sample.jpg');
        const response = await fetch(resolveApiUrl('/api/attendance/biometrics/enroll/analyze-sample'), {
          method: 'POST', headers: { Authorization: `Bearer ${getAuthToken() || ''}` }, body: form,
        });
        const data = await response.json().catch(() => ({}));
        if (!active) return;
        if (!response.ok || !data?.success) {
          setFeedback(data?.code === 'ACTIVE_SUBJECT_CONSENT_REQUIRED'
            ? `Consent is missing. The cadet must grant it from their own account using regimental number ${regimentalNumber || 'not available'}.`
            : data?.message || `Sample analysis failed (${data?.code || response.status}).`);
        } else if (!data.accepted) {
          setFeedback(sampleRejection(data.reason || data.verdict || 'UNKNOWN'));
        } else {
          const expected = ENROLLMENT_POSES[samples.length];
          if (data.pose !== expected.key) {
            const poseNames: Record<string, string> = { FRONT: 'front', LEFT: 'slightly left', RIGHT: 'slightly right', UP: 'slightly up', DOWN: 'slightly down' };
            setFeedback(`Face verified as live, but pose is ${poseNames[data.pose] || 'not recognized'}. ${expected.label} for sample ${samples.length + 1}/5.`);
          } else {
            setSamples((previous) => [...previous, frame]);
            setFeedback(`Sample ${samples.length + 1}/5 captured. ${samples.length + 1 < 5 ? `Next: ${ENROLLMENT_POSES[samples.length + 1].label}.` : 'All five guided samples passed. Review and enroll when ready.'}`);
          }
        }
      } catch (error) {
        if (active) setFeedback(error instanceof Error ? error.message : 'Local face-service sample analysis failed.');
      }
      if (active) timer = window.setTimeout(analyzeCurrentFrame, 900);
    };
    setFeedback(`Sample ${samples.length + 1}/5: ${ENROLLMENT_POSES[samples.length].label}.`);
    timer = window.setTimeout(analyzeCurrentFrame, 300);
    return () => { active = false; if (timer !== undefined) window.clearTimeout(timer); };
  }, [captureStarted, previewOnly, previewReady, hasConsent, localServiceReady, samples.length, cadetId, regimentalNumber]);

  const stopCamera = () => {
    setCaptureStarted(false);
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setStreamReady(false);
    setPreviewReady(false);
    setPreviewOnly(false);
  };

  const startCamera = async (testOnly = false) => {
    setFeedback('');
    const contextError = localCameraContextError({
      secureContext: typeof window !== 'undefined' && window.isSecureContext,
      hostname: typeof window !== 'undefined' ? window.location.hostname : '',
    });
    if (contextError) { setFeedback(contextError); return; }
    if (!navigator.mediaDevices?.getUserMedia) {
      setFeedback('This browser does not provide camera access. Use a supported browser on localhost or HTTPS. Browser error: MediaDevicesUnavailable.');
      return;
    }
    if (!testOnly && !hasConsent) {
      setFeedback('No active cadet consent. The cadet must grant consent from their own account before enrollment capture.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 720 }, height: { ideal: 720 } }, audio: false });
      streamRef.current = stream;
      setPreviewOnly(testOnly);
      setCaptureStarted(!testOnly);
      setStreamReady(true);
      setPreviewReady(false);
      const video = videoRef.current;
      if (!video) {
        stream.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
        setStreamReady(false);
        setFeedback('The camera opened but the preview element is unavailable. Close and reopen the enrollment dialog.');
        return;
      }
      video.srcObject = stream;
      try { await video.play(); }
      catch (error: any) {
        setFeedback(`Camera access was granted, but the browser could not start video playback. Click Start again or check the browser media settings. Browser error: ${error?.name || 'UnknownError'}.`);
      }
    } catch (error: any) {
      setFeedback(localCameraErrorMessage(error));
    }
  };

  const submitEnrollment = async () => {
    if (!statusData?.hasActiveConsent || samples.length !== 5) return;
    setBusy(true); setFeedback('Processing five samples on the local face service…');
    try {
      const form = new FormData();
      form.set('cadetId', cadetId);
      samples.forEach((sample, index) => form.append('frames', sample, `sample-${index + 1}.jpg`));
      const response = await fetch(resolveApiUrl('/api/attendance/biometrics/enroll'), {
        method: 'POST', headers: { Authorization: `Bearer ${getAuthToken() || ''}` }, body: form,
      });
      const data = await response.json();
      setFeedback(data?.message || (response.ok ? 'Enrollment completed.' : 'Enrollment failed.'));
      if (response.ok) {
        setSamples([]);
        setStatusData((current: any) => ({ ...current, enrollmentStatus: 'ENROLLED', enrollment: { ...current?.enrollment, status: 'ENROLLED', enrolledAt: data.enrolledAt } }));
        stopCamera();
      }
    } catch { setFeedback('Enrollment service is unavailable. Manual attendance remains available.'); }
    finally { setBusy(false); }
  };

  const close = () => { setCaptureStarted(false); stopCamera(); onClose(); };

  return (
    <div className="modal-backdrop face-enrollment-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <section className="institutional-modal-card face-enrollment-dialog" role="dialog" aria-modal="true" aria-labelledby="face-enrollment-title">
        <header className="face-enrollment-header">
          <div className="face-enrollment-title-group"><span className="face-enrollment-icon"><ShieldAlert size={22} /></span><div><span className="face-enrollment-eyebrow">FACE ENROLLMENT</span><h2 id="face-enrollment-title">{localVolunteerUiEnabled ? 'Local Volunteer Enrollment' : 'Biometric Enrollment Unavailable'}</h2></div></div>
          <button type="button" className="face-enrollment-close" onClick={close} aria-label="Close face enrollment"><X size={19} /></button>
        </header>
        <div className="face-enrollment-content">
          <div className="face-enrollment-notice" aria-label="Selected cadet" style={{ marginBottom: '1rem', padding: '1rem', border: '2px solid var(--navy-primary)' }}>
            <div style={{ fontSize: '1.35rem', fontWeight: 800 }}>{cadetName}</div>
            <div style={{ fontSize: '1.1rem', fontWeight: 700, marginTop: '.2rem' }}>Regimental number: {regimentalNumber || 'Not available'}</div>
          </div>
          <div className="face-enrollment-notice"><h3>{cadetName}</h3><p>Cadet ID: {cadetId}</p><p>Enrollment status: <strong>{statusData?.enrollmentStatus || 'Loading'}</strong></p><p>Consent: <strong>{hasConsent ? 'Active subject consent recorded' : 'No active consent'}</strong></p></div>
          {!hasConsent && <p role="status" className="face-enrollment-guidance"><strong>This cadet must grant consent from their own account.</strong> Log in using regimental number <strong>{regimentalNumber || 'not available'}</strong> and grant biometric consent there. The staff panel cannot grant consent for the cadet.</p>}
          {!localVolunteerUiEnabled ? <p className="face-enrollment-guidance">Camera capture is disabled because the frontend local-volunteer flag is off. Consent must be granted by the cadet while logged in to their own account. Manual attendance remains available.</p> : <>
            <p className="face-enrollment-guidance">Local development and consenting volunteer testing only. Production activation remains disabled. The selected cadet must have already granted their own consent from their account.</p>
            <p role="status" className="face-enrollment-guidance">{readinessMessages[statusData?.localReadiness?.reason] || 'Checking local face-service and model readiness…'}</p>
            <div className="face-enrollment-camera" style={{ position: 'relative' }}>
              <video ref={videoRef} muted playsInline autoPlay onPlaying={() => setPreviewReady(true)} onError={() => setFeedback(localCameraErrorMessage({ name: 'MediaPlaybackError' }))} aria-label="Local volunteer face enrollment camera preview" style={{ display: streamReady ? 'block' : 'none', width: '100%', maxWidth: 360, aspectRatio: '1', objectFit: 'cover', borderRadius: '50%', border: '3px solid var(--navy-primary)' }} />
              {!previewReady && <div role="status" aria-label="Camera preview status" style={{ width: 'min(80vw, 360px)', aspectRatio: '1', borderRadius: '50%', border: '3px dashed var(--navy-primary)', display: 'grid', placeItems: 'center', textAlign: 'center', padding: '2rem' }}>{streamReady ? 'Starting live preview…' : 'Camera preview is off'}</div>}
              {previewOnly && previewReady && <p role="status">Preview-only camera test. No image is captured, uploaded, or saved.</p>}
            </div>
            <div style={{ display: 'flex', gap: '.6rem', flexWrap: 'wrap' }}>
              {!streamReady && <button type="button" className="btn-secondary btn-sm" onClick={() => void startCamera()} disabled={busy}><Camera size={15} /> Start local camera</button>}
              {!streamReady && <button type="button" className="btn-secondary btn-sm" onClick={() => void startCamera(true)} disabled={busy}><Camera size={15} /> Test camera (preview only)</button>}
              {streamReady && <button type="button" className="btn-secondary btn-sm" onClick={() => void stopCamera()} disabled={busy}>Stop camera</button>}
              {streamReady && !previewOnly && <div role="status" aria-live="polite">Guided capture progress: {samples.length}/5{captureStarted && samples.length < 5 ? ` · ${ENROLLMENT_POSES[samples.length].label}` : ''}</div>}
              {samples.length === 5 && <button type="button" className="btn-primary btn-sm" onClick={() => void submitEnrollment()} disabled={!hasConsent || !localServiceReady || busy}>Enroll {cadetName}</button>}
            </div>
            {hasConsent && !localServiceReady && <p role="status" className="face-enrollment-guidance">{readinessMessages[statusData?.localReadiness?.reason] || 'Local face service readiness is unavailable.'} Camera preview is allowed, but enrollment capture is disabled.</p>}
          </>}
          {feedback && <div role="status" className="face-enrollment-guidance">{feedback}</div>}
          <footer className="face-enrollment-footer"><button type="button" className="btn-primary face-enrollment-dismiss" onClick={close}>Close</button></footer>
        </div>
      </section>
    </div>
  );
};
