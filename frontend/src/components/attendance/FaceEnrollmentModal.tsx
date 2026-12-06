import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, ShieldAlert, X } from 'lucide-react';
import { getAuthToken, resolveApiUrl } from '../../utils/api';
import { isLocalVolunteerUiEnabled } from '../../utils/localBiometricReadiness.mjs';
import { localCameraContextError, localCameraErrorMessage } from '../../utils/localCameraErrors.mjs';
import { enrollmentFailureMessage, enrollmentHoldProgress, enrollmentPoses, enrollmentSampleCount, ENROLLMENT_SAMPLE_INTERVAL_MS } from '../../utils/faceEnrollmentCapture.mjs';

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
  const dialogRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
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

  const stopCamera = useCallback(() => {
    setCaptureStarted(false);
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setStreamReady(false);
    setPreviewReady(false);
    setPreviewOnly(false);
  }, []);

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

  const close = useCallback(() => { setCaptureStarted(false); stopCamera(); onCloseRef.current(); }, [stopCamera]);

  useEffect(() => {
    if (!doneEnrolled) return;
    const timer = window.setTimeout(close, 3500);
    return () => window.clearTimeout(timer);
  }, [close, doneEnrolled]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeButtonRef.current?.focus();
    const handleDialogKeys = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )).filter((element) => element.getClientRects().length > 0);
      if (focusable.length === 0) {
        event.preventDefault();
        dialogRef.current.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || !dialogRef.current.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !dialogRef.current.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', handleDialogKeys);
    return () => {
      document.removeEventListener('keydown', handleDialogKeys);
      previouslyFocused?.focus();
    };
  }, [close]);

  const feedbackIsError = /(too dark|backlit|too far|blurr|turned too far|liveness failed|multiple faces|unavailable|failed|denied|not available|could not|missing|no active consent|no face|error)/i.test(feedback);
  const ringState = doneEnrolled || (samples.length > 0 && /captured|passed/i.test(feedback))
    ? 'captured'
    : feedbackIsError ? 'error'
      : streamReady ? 'adjusting' : 'idle';
  const stateLabel = doneEnrolled
    ? 'Done, enrolled'
    : feedbackIsError
      ? feedback
      : feedback.includes('captured') || feedback.includes('passed')
        ? `Captured ${samples.length}/${sampleCount}`
        : captureStarted
          ? captureHoldProgress > 0 ? 'Hold still' : samples.length > 0 ? `Captured ${samples.length}/${sampleCount}` : 'Look straight at the camera'
          : previewOnly && previewReady ? 'Preview only — no samples captured'
            : streamReady ? 'Camera ready'
              : !hasConsent ? 'Cadet consent required'
                : 'Camera off — ready to start';
  const readinessReason = !localVolunteerUiEnabled
    ? 'Local camera is disabled in this build.'
    : !hasConsent
      ? 'The cadet must grant consent from their own account before enrollment.'
      : !localServiceReady
        ? readinessMessages[statusData?.localReadiness?.reason] || 'Waiting for local face-service readiness.'
        : samples.length < sampleCount
          ? streamReady ? `Capture all ${sampleCount} samples before enrollment (${samples.length}/${sampleCount}).` : `Start the camera to capture ${sampleCount} frontal samples (${samples.length}/${sampleCount}).`
          : null;
  const canEnroll = hasConsent && localServiceReady && samples.length === sampleCount && !busy;
  const primaryAction = streamReady ? 'stop' : samples.length === sampleCount ? 'enroll' : 'start';
  const runPrimaryAction = () => {
    if (primaryAction === 'stop') void stopCamera();
    else if (primaryAction === 'enroll') void submitEnrollment();
    else void startCamera();
  };

  return (
    <div className="modal-backdrop face-enrollment-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <section ref={dialogRef} tabIndex={-1} className="institutional-modal-card face-enrollment-dialog" role="dialog" aria-modal="true" aria-labelledby="face-enrollment-title">
        <header className="face-enrollment-header">
          <div className="face-enrollment-title-group"><span className="face-enrollment-icon"><ShieldAlert size={22} /></span><div><span className="face-enrollment-eyebrow">FACE ENROLLMENT</span><h2 id="face-enrollment-title">{!localVolunteerUiEnabled ? 'Biometric Enrollment Unavailable' : selfService ? 'Face attendance enrollment' : 'Local Volunteer Enrollment'}</h2></div></div>
          <button ref={closeButtonRef} type="button" className="face-enrollment-close" onClick={close} aria-label="Close face enrollment"><X size={19} /></button>
        </header>

        <div className="face-enrollment-content">
          <div className="face-enrollment-layout">
            <section className="face-enrollment-camera-column" aria-label="Face capture">
              <div className={`face-enrollment-camera-ring face-enrollment-ring-${ringState}`}>
                <div className="face-enrollment-camera-stage">
                  <video ref={videoRef} muted playsInline autoPlay onPlaying={() => setPreviewReady(true)} onError={() => setFeedback(localCameraErrorMessage({ name: 'MediaPlaybackError' }))} aria-label="Local volunteer face enrollment camera preview" style={{ display: streamReady ? 'block' : 'none' }} />
                  {!previewReady && <div className="face-enrollment-camera-placeholder" role="status" aria-label="Camera preview status">{streamReady ? 'Starting live preview…' : 'Camera preview is off'}</div>}
                  {previewOnly && previewReady && <div className="face-enrollment-preview-note">Preview only — no samples captured</div>}
                </div>
              </div>

              <div className={`face-enrollment-state face-enrollment-state-${ringState}`} aria-live="polite" aria-atomic="true">{stateLabel}</div>
              <div className="face-enrollment-segments" role="progressbar" aria-label="Face enrollment sample progress" aria-valuemin={0} aria-valuemax={sampleCount} aria-valuenow={samples.length} style={{ '--enrollment-segment-count': sampleCount } as React.CSSProperties}>
                {Array.from({ length: sampleCount }, (_, index) => <span key={index} className={index < samples.length ? 'is-complete' : index === samples.length && captureStarted ? ringState === 'error' ? 'is-error' : 'is-active' : ''} />)}
              </div>
              <div className="face-enrollment-progress-copy">Samples {samples.length}/{sampleCount}</div>
              <button type="button" className="face-enrollment-camera-test" onClick={() => void startCamera(true)} disabled={streamReady || busy || !localVolunteerUiEnabled}>Test camera (preview only)</button>
            </section>

            <section className="face-enrollment-info-column" aria-label="Enrollment details">
              <div className="face-enrollment-status-row">
                <div className="face-enrollment-status-cell face-enrollment-person-cell"><span>Cadet</span><strong>{cadetName}</strong><small>{regimentalNumber || 'Regimental number unavailable'}</small></div>
                <div className="face-enrollment-status-cell"><span>Consent</span><strong className={hasConsent ? 'status-good' : 'status-waiting'}>{statusData ? hasConsent ? 'Granted' : 'Required' : 'Checking'}</strong></div>
                <div className="face-enrollment-status-cell"><span>Enrollment</span><strong>{statusData?.enrollmentStatus?.replace(/_/g, ' ') || 'Checking'}</strong></div>
                <div className="face-enrollment-status-cell"><span>Samples</span><strong>{samples.length}/{sampleCount}</strong></div>
              </div>

              {!hasConsent && <div className="face-enrollment-inline-notice"><strong>Consent required.</strong> The cadet must grant consent from their own account{regimentalNumber ? ` using ${regimentalNumber}` : ''}. Staff cannot grant consent for them.</div>}
              <div className={`face-enrollment-readiness ${localServiceReady ? 'is-ready' : 'is-waiting'}`} role="status">{localVolunteerUiEnabled ? readinessMessages[statusData?.localReadiness?.reason] || 'Checking local face-service and model readiness…' : 'Local camera capture is disabled in this build. Manual attendance remains available.'}</div>

              <ol className="face-enrollment-steps">
                <li className={hasConsent ? 'is-complete' : 'is-current'}><span>1</span><div><strong>Consent</strong><small>{hasConsent ? 'Cadet consent is active' : 'Cadet grants own consent'}</small></div></li>
                <li className={samples.length > 0 ? 'is-current' : ''}><span>2</span><div><strong>Capture</strong><small>{captureStarted ? poses[samples.length]?.label || 'Samples complete' : 'Frontal samples with quality and liveness checks'}</small></div></li>
                <li className={doneEnrolled ? 'is-complete' : ''}><span>3</span><div><strong>Enroll</strong><small>{doneEnrolled ? 'Protected template saved' : 'Encrypted storage and duplicate-face check'}</small></div></li>
              </ol>

              <details className="face-enrollment-details">
                <summary>Details <span>Local development and volunteer testing only</span></summary>
                <p>Face capture is optional. Production biometric attendance remains disabled. A cadet may withdraw consent at any time; withdrawal deletes their stored template.</p>
              </details>

              {feedbackIsError && <div className="face-enrollment-error" role="alert">{feedback}</div>}
              {doneEnrolled && <div className="face-enrollment-success face-enrollment-success-confirmation" role="status" aria-live="polite"><strong>Face enrolled successfully — {regimentalNumber || 'Regimental number unavailable'}</strong><span>{cadetName}’s protected volunteer template was saved. This dialog closes automatically.</span></div>}
            </section>
          </div>
        </div>

        <footer className="face-enrollment-footer">
          <div className="face-enrollment-action-help" aria-live="polite">{busy ? 'Saving the protected template…' : primaryAction === 'enroll' && !canEnroll ? readinessReason : primaryAction === 'stop' && samples.length === sampleCount ? 'Stop the camera to finish enrollment.' : readinessReason}</div>
          <div className="face-enrollment-footer-actions">
            <button type="button" className="btn-primary face-enrollment-primary" onClick={runPrimaryAction} disabled={busy || (primaryAction === 'start' && (!localVolunteerUiEnabled || !hasConsent || !statusData)) || (primaryAction === 'enroll' && !canEnroll)}>
              <Camera size={17} /> {primaryAction === 'stop' ? 'Stop camera' : primaryAction === 'enroll' ? selfService ? 'Enroll my face' : `Enroll ${cadetName}` : 'Start camera'}
            </button>
            <button type="button" className="btn-secondary face-enrollment-dismiss" onClick={close}>Close</button>
          </div>
        </footer>
      </section>
    </div>
  );
});

FaceEnrollmentModal.displayName = 'FaceEnrollmentModal';
