import React, { useEffect, useRef, useState } from 'react';
import { Camera, ShieldAlert, X } from 'lucide-react';
import { getAuthToken, resolveApiUrl } from '../../utils/api';
import { isLocalVolunteerUiEnabled } from '../../utils/localBiometricReadiness.mjs';
import { localCameraContextError, localCameraErrorMessage } from '../../utils/localCameraErrors.mjs';
import { enrollmentCaptureProgress, enrollmentFailureMessage, enrollmentHoldProgress, enrollmentPoses, enrollmentSampleCount, ENROLLMENT_SAMPLE_INTERVAL_MS } from '../../utils/faceEnrollmentCapture.mjs';

interface FaceEnrollmentModalProps { cadetId: string; cadetName: string; regimentalNumber: string; selfService?: boolean; onClose: () => void }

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
  ACTIVE_LIVENESS_UNAVAILABLE: 'The server-side blink detector is missing or unavailable. Check the Face Landmarker model and MediaPipe installation.',
};

export const FaceEnrollmentModal = React.memo(({ cadetId, cadetName, regimentalNumber, selfService = false, onClose }: FaceEnrollmentModalProps) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const lastSampleCaptureAtRef = useRef<number | null>(null);
  const [statusData, setStatusData] = useState<any>(null);
  const [streamReady, setStreamReady] = useState(false);
  const [previewReady, setPreviewReady] = useState(false);
  const [previewOnly, setPreviewOnly] = useState(false);
  const [samples, setSamples] = useState<Blob[]>([]);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [captureStarted, setCaptureStarted] = useState(false);
  const [captureHoldProgress, setCaptureHoldProgress] = useState(0);
  const [doneEnrolled, setDoneEnrolled] = useState(false);
  const sampleCount = enrollmentSampleCount(statusData?.enrollmentSampleCount);
  const poses = enrollmentPoses(sampleCount);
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
    if (!captureStarted || previewOnly || !previewReady || !hasConsent || !localServiceReady || samples.length >= sampleCount) return;
    let active = true;
    let timer: number | undefined;
    const analyzeCurrentFrame = async () => {
      const video = videoRef.current;
      if (!active) return;
      if (!video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight) {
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
          setCaptureHoldProgress(0);
          setFeedback(data?.code === 'ACTIVE_SUBJECT_CONSENT_REQUIRED'
            ? `Consent is missing. The cadet must grant it from their own account using regimental number ${regimentalNumber || 'not available'}.`
            : data?.message || `Sample analysis failed (${data?.code || response.status}).`);
        } else if (!data.accepted) {
          setCaptureHoldProgress(0);
          setFeedback(enrollmentFailureMessage(data.reason || data.verdict || 'UNKNOWN'));
        } else {
          const expected = poses[samples.length];
          if (data.pose !== expected.key) {
            setCaptureHoldProgress(0);
            setFeedback(data.pose === 'TURNED_TOO_FAR' ? enrollmentFailureMessage('TURNED_TOO_FAR') : `Keep facing forward for sample ${samples.length + 1}/${sampleCount}.`);
          } else {
            const now = Date.now();
            const previousCapture = lastSampleCaptureAtRef.current;
            const cadence = previousCapture === null ? { percent: 100, complete: true } : enrollmentHoldProgress(previousCapture, now);
            setCaptureHoldProgress(cadence.percent);
            if (previousCapture === null || cadence.complete) {
              setSamples((previous) => [...previous, frame]);
              lastSampleCaptureAtRef.current = now;
              setCaptureHoldProgress(0);
              setFeedback(samples.length + 1 < sampleCount ? `Frontal sample ${samples.length + 1}/${sampleCount} captured. Keep facing forward; next sample in about one second.` : 'All frontal samples passed. Review and enroll to finish.');
            } else setFeedback(`Good frontal frame. Next sample in about ${Math.ceil((ENROLLMENT_SAMPLE_INTERVAL_MS - (now - previousCapture)) / 100) / 10} seconds.`);
          }
        }
      } catch (error) {
        if (active) { setCaptureHoldProgress(0); setFeedback(error instanceof Error ? error.message : 'Local face-service sample analysis failed.'); }
      }
      if (active) timer = window.setTimeout(analyzeCurrentFrame, 120);
    };
    setFeedback(`Sample ${samples.length + 1}/${sampleCount}: ${poses[samples.length].label}.`);
    timer = window.setTimeout(analyzeCurrentFrame, 100);
    return () => { active = false; if (timer !== undefined) window.clearTimeout(timer); };
  }, [captureStarted, previewOnly, previewReady, hasConsent, localServiceReady, samples.length, sampleCount, cadetId, regimentalNumber]);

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
    if (!statusData?.hasActiveConsent || samples.length !== sampleCount) return;
    setBusy(true); setFeedback(`Processing ${sampleCount} samples on the local face service…`);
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
        setDoneEnrolled(true);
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
          <div className="face-enrollment-title-group"><span className="face-enrollment-icon"><ShieldAlert size={22} /></span><div><span className="face-enrollment-eyebrow">FACE ENROLLMENT</span><h2 id="face-enrollment-title">{!localVolunteerUiEnabled ? 'Biometric Enrollment Unavailable' : selfService ? 'Face attendance enrollment' : 'Local Volunteer Enrollment'}</h2></div></div>
          <button type="button" className="face-enrollment-close" onClick={close} aria-label="Close face enrollment"><X size={19} /></button>
        </header>
        <div className="face-enrollment-content">
          <div className="face-enrollment-notice" aria-label="Selected cadet" style={{ marginBottom: '1rem', padding: '1rem', border: '2px solid var(--navy-primary)' }}>
            <div style={{ fontSize: '1.35rem', fontWeight: 800 }}>{cadetName}</div>
            <div style={{ fontSize: '1.1rem', fontWeight: 700, marginTop: '.2rem' }}>Regimental number: {regimentalNumber || 'Not available'}</div>
          </div>
          <div className="face-enrollment-notice"><h3>{selfService ? 'Your account' : cadetName}</h3>{!selfService && <p>Cadet ID: {cadetId}</p>}<p>Enrollment status: <strong>{statusData?.enrollmentStatus || 'Loading'}</strong></p><p>Consent: <strong>{hasConsent ? 'Active subject consent recorded' : 'No active consent'}</strong></p><p>Guided samples required: <strong>{sampleCount}</strong></p></div>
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
              {streamReady && !previewOnly && <div role="status" aria-live="polite" style={{ width: 'min(100%, 360px)' }}>
                <div>Guided capture progress: {samples.length}/{sampleCount}{captureStarted && samples.length < sampleCount ? ` · ${poses[samples.length].label}` : ''}</div>
                <div role="progressbar" aria-label="Face enrollment capture progress" aria-valuemin={0} aria-valuemax={sampleCount} aria-valuenow={samples.length + (captureHoldProgress > 0 ? captureHoldProgress / 100 : 0)} style={{ height: 10, marginTop: 6, background: '#dbe3ec', borderRadius: 8, overflow: 'hidden' }}>
                  <div style={{ height: '100%', width: `${enrollmentCaptureProgress(samples.length, sampleCount, captureHoldProgress)}%`, background: '#16794b', transition: 'width 100ms linear' }} />
                </div>
              </div>}
              {samples.length === sampleCount && <button type="button" className="btn-primary btn-sm" onClick={() => void submitEnrollment()} disabled={!hasConsent || !localServiceReady || busy}>{selfService ? 'Enroll my face' : `Enroll ${cadetName}`}</button>}
            </div>
            {hasConsent && !localServiceReady && <p role="status" className="face-enrollment-guidance">{readinessMessages[statusData?.localReadiness?.reason] || 'Local face service readiness is unavailable.'} Camera preview is allowed, but enrollment capture is disabled.</p>}
          </>}
          {feedback && <div role="status" className="face-enrollment-guidance">{feedback}</div>}
          {doneEnrolled && <div role="status" aria-live="polite" className="face-enrollment-guidance"><strong>Done, enrolled.</strong> {cadetName}’s protected local volunteer template was saved.</div>}
          <footer className="face-enrollment-footer"><button type="button" className="btn-primary face-enrollment-dismiss" onClick={close}>Close</button></footer>
        </div>
      </section>
    </div>
  );
});

FaceEnrollmentModal.displayName = 'FaceEnrollmentModal';
