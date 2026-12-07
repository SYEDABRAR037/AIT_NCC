import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ClipboardCheck,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  Square,
  UserCheck,
  Volume2,
  VolumeX,
  X,
  XCircle,
} from 'lucide-react';
import { getApiBaseUrl, getAuthToken, resolveApiUrl, safeApiFetch } from '../../utils/api';
import { attendanceMarkFeedback } from '../../utils/nccAttendanceUtils.mjs';
import { normalizeLocalFrameDiagnostic, shouldShowLocalScanDiagnostics } from '../../utils/localScanDiagnostics.mjs';
import './CircularFaceScanner.css';
import { stopMediaStreamTracks } from '../../utils/stopMediaStreamTracks.mjs';
import { isLocalScannerReady, isLocalVolunteerUiEnabled, isLoopbackHost, localReadinessMessage } from '../../utils/localBiometricReadiness.mjs';
import { useAuth } from '../../context/AuthContext';
import { appendLatestDiagnostics, LOCAL_DIAGNOSTIC_ROW_LIMIT, SCAN_FRAME_GAP_MS, SCAN_POLL_INTERVAL_MS, SUCCESS_CONFIRMATION_MS } from '../../utils/scanCaptureTiming.mjs';
import { activeLivenessFailureMessage, activeLivenessPrompt, attendanceConfirmation, scannerFailureTitle } from '../../utils/activeLivenessUi.mjs';

export type ScannerUiState =
  | 'INITIALIZING'
  | 'READY_TO_SCAN'
  | 'FACE_DETECTED'
  | 'VERIFYING'
  | 'SUCCESS'
  | 'ALREADY_MARKED'
  | 'UNKNOWN_FACE'
  | 'LIVENESS_FAILURE';

interface SessionSummary {
  id: string;
  title: string;
  activity: string;
  targetPlatoon?: string | null;
  date: string | Date;
  expectedCount: number;
  presentCount: number;
  status: string;
}

interface RosterCadet {
  id: string;
  fullName: string;
  regimentalNumber: string;
  collegeRollNumber?: string | null;
  platoonName?: string | null;
  attendanceStatus: string | null;
}

interface RecentScanEntry {
  id: string;
  fullName: string;
  regimentalNumber: string;
  platoonName: string;
  time: string;
  method: string;
}

interface LocalFrameDiagnostic {
  verdict: string; detectionScore: number | null; faceWidthPx: number | null; faceHeightPx: number | null;
  blur: number | null; livenessScore: number | null; bestMatchScore: number | null; margin: number | null;
  roundTripMs: number; faceToPresentMs?: number | null; confirmationState: string; blinkState: string;
}

interface CircularFaceScannerProps {
  session: SessionSummary;
  onClose: () => void;
  onSessionUpdated: () => void;
  onOpenReport?: (sessionId: string) => void;
}

const SCANNER_COPY: Record<ScannerUiState, { heading: string; detail: string; ringClass: string }> = {
  INITIALIZING: {
    heading: 'Initializing camera...',
    detail: 'Checking biometric provider readiness, session lock, and device permissions.',
    ringClass: 'state-initializing',
  },
  READY_TO_SCAN: {
    heading: 'Position your face inside the circle.',
    detail: 'Center one cadet inside the scanning frame with steady lighting.',
    ringClass: 'state-ready',
  },
  FACE_DETECTED: {
    heading: 'Face detected. Hold still.',
    detail: 'Validating framing, illumination, sharpness, and single-face visibility...',
    ringClass: 'state-detected',
  },
  VERIFYING: {
    heading: 'Verifying identity...',
    detail: 'Running server-side liveness check and 1:1 protected verification...',
    ringClass: 'state-verifying',
  },
  SUCCESS: {
    heading: 'ATTENDANCE MARKED!',
    detail: 'Verified and recorded cleanly. Preparing scanner for next cadet...',
    ringClass: 'state-success',
  },
  ALREADY_MARKED: {
    heading: 'Already marked present.',
    detail: 'Duplicate attendance prevented cleanly. Ready for next cadet.',
    ringClass: 'state-warning',
  },
  UNKNOWN_FACE: {
    heading: 'Cadet not recognized.',
    detail: 'Retry capture or record via authorized manual attendance fallback.',
    ringClass: 'state-error',
  },
  LIVENESS_FAILURE: {
    heading: 'Unable to verify live presence. Please try again.',
    detail: 'Presentation attack / spoof suspected or live check failed. Record remains unmarked.',
    ringClass: 'state-error',
  },
};

function playSubtleSuccessTone(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.14);
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.3);
  } catch {
    // Non-critical audio cue
  }
}

export const CircularFaceScanner: React.FC<CircularFaceScannerProps> = ({
  session,
  onClose,
  onSessionUpdated,
  onOpenReport,
}) => {
  const { user } = useAuth();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const scannerShellRef = useRef<HTMLDivElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const resetTimerRef = useRef<number | null>(null);

  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [leaseToken, setLeaseToken] = useState<string | null>(null);
  const [scannerState, setScannerState] = useState<ScannerUiState>('INITIALIZING');
  const [sessionStatus, setSessionStatus] = useState<string>(session.status || 'ACTIVE');
  const [providerCleared, setProviderCleared] = useState<boolean>(false);
  const [localReadinessReason, setLocalReadinessReason] = useState<string>('Checking local biometric configuration…');
  const [lockConflict, setLockConflict] = useState<string | null>(null);
  const [lockHolder, setLockHolder] = useState<{ id?: string; fullName?: string; role?: string } | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [manualDrawerOpen, setManualDrawerOpen] = useState<boolean>(false);
  const [roster, setRoster] = useState<RosterCadet[]>([]);
  const [rosterSearch, setRosterSearch] = useState<string>('');
  const [stats, setStats] = useState({
    expected: session.expectedCount || 0,
    present: session.presentCount || 0,
    remaining: Math.max(0, (session.expectedCount || 0) - (session.presentCount || 0)),
  });
  const [lastMatched, setLastMatched] = useState<{
    fullName: string;
    regimentalNumber: string;
    platoonName: string;
    time: string;
    verificationStatus: string;
    faceToPresentMs: number | null;
  } | null>(null);
  const [recentScans, setRecentScans] = useState<RecentScanEntry[]>([]);
  const [busyAction, setBusyAction] = useState<boolean>(false);
  const [manualFeedback, setManualFeedback] = useState<string>('');
  const [scanFailureTitle, setScanFailureTitle] = useState<string>('');
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [cameraRestartRequired, setCameraRestartRequired] = useState(false);
  const [fullscreenError, setFullscreenError] = useState('');
  const [localModelReady, setLocalModelReady] = useState(false);
  const [localGalleryTemplateCount, setLocalGalleryTemplateCount] = useState(0);
  const [localGalleryState, setLocalGalleryState] = useState<'unknown' | 'empty' | 'loaded'>('unknown');
  const [localGalleryReason, setLocalGalleryReason] = useState('');
  const [localGalleryBlockedCadets, setLocalGalleryBlockedCadets] = useState<Array<{ fullName: string; regimentalNumber: string; reason: string }>>([]);
  const [localDiagnostics, setLocalDiagnostics] = useState<LocalFrameDiagnostic[]>([]);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [activeChallengePrompt, setActiveChallengePrompt] = useState('');
  const scanInFlightRef = useRef(false);

  const localVolunteerMode = isLocalVolunteerUiEnabled({
    development: import.meta.env.DEV,
    flag: import.meta.env.VITE_LOCAL_BIOMETRIC_VOLUNTEER_MODE,
    hostname: typeof window !== 'undefined' ? window.location.hostname : '',
  });
  const isLocalDevHost = import.meta.env.DEV && isLoopbackHost(typeof window !== 'undefined' ? window.location.hostname : '');
  const showLocalDiagnostics = localVolunteerMode && shouldShowLocalScanDiagnostics({
    enabled: import.meta.env.VITE_LOCAL_SCAN_DIAGNOSTICS === 'true',
    apiBaseUrl: getApiBaseUrl(),
    pageHostname: typeof window !== 'undefined' ? window.location.hostname : '',
  });

  useEffect(() => {
    const root = document.documentElement;
    const body = document.body;
    const rootAlreadyLocked = root.classList.contains('scanner-page-lock');
    const bodyAlreadyLocked = body.classList.contains('scanner-page-lock');
    root.classList.add('scanner-page-lock');
    body.classList.add('scanner-page-lock');
    return () => {
      if (!rootAlreadyLocked) root.classList.remove('scanner-page-lock');
      if (!bodyAlreadyLocked) body.classList.remove('scanner-page-lock');
    };
  }, []);

  const appendLocalFrameDiagnostic = (diagnostics: any, fallbackVerdict: string, roundTripMs: number, fallbackBlinkState: string) => {
    if (!showLocalDiagnostics) return;
    const row: LocalFrameDiagnostic = normalizeLocalFrameDiagnostic(diagnostics, fallbackVerdict, roundTripMs, fallbackBlinkState);
    setLocalDiagnostics((previous) => appendLatestDiagnostics(previous, row, LOCAL_DIAGNOSTIC_ROW_LIMIT));
  };
  const configuredFrames = Number(import.meta.env.VITE_SCAN_CONFIRM_FRAMES || '3');
  const scanFrameCount = Number.isInteger(configuredFrames) && configuredFrames >= 3 && configuredFrames <= 9 && configuredFrames % 2 === 1 ? configuredFrames : 3;

  const stopCameraStream = useCallback(() => {
    if (streamRef.current) {
      stopMediaStreamTracks(streamRef.current);
      streamRef.current = null;
    }
    setCameraStream(null);
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  useEffect(() => {
    if (videoRef.current && cameraStream) {
      videoRef.current.srcObject = cameraStream;
    }
  }, [cameraStream]);

  const refreshLiveData = useCallback(async () => {
    const [statsRes, rosterRes] = await Promise.all([
      safeApiFetch(`/api/attendance/sessions/${session.id}/live-stats`),
      safeApiFetch(`/api/attendance/sessions/${session.id}/eligible-cadets`),
    ]);
    if (statsRes.ok && statsRes.data?.stats) {
      setStats(statsRes.data.stats);
      if (statsRes.data.sessionStatus) setSessionStatus(statsRes.data.sessionStatus);
    }
    if (rosterRes.ok && Array.isArray(rosterRes.data?.cadets)) {
      setRoster(rosterRes.data.cadets);
    }
  }, [session.id]);

  const startCameraIfPermitted = useCallback(async (cleared: boolean, deviceId?: string) => {
    if (!cleared && !localVolunteerMode) {
      setCameraError(isLocalDevHost ? localReadinessMessage(localReadinessReason) : 'Camera disabled until biometric recognition and PAD provider clearance are approved.');
      setScannerState('READY_TO_SCAN');
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Browser camera API is unavailable. Use manual attendance fallback.');
      setScannerState('READY_TO_SCAN');
      return;
    }
    try {
      stopCameraStream();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: deviceId ? { deviceId: { exact: deviceId } } : { facingMode: 'user', width: { ideal: 720 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = stream;
      stream.getVideoTracks().forEach((track) => {
        track.addEventListener('ended', () => {
          setCameraError('Camera disconnected. Reconnect it or switch to manual attendance.');
          setCameraStream(null);
          setScannerState('READY_TO_SCAN');
        }, { once: true });
      });
      setCameraStream(stream);
      const devices = await navigator.mediaDevices.enumerateDevices();
      setCameras(devices.filter((d) => d.kind === 'videoinput'));
      setCameraError(null);
      setScannerState('READY_TO_SCAN');
    } catch (err: any) {
      const msg = err?.name === 'NotAllowedError'
        ? 'Camera permission blocked by browser or site policy. Manual attendance remains ready.'
        : 'Camera unavailable on this device. Use manual attendance fallback.';
      setCameraError(msg);
      setScannerState('READY_TO_SCAN');
    }
  }, [localVolunteerMode, stopCameraStream]);

  useEffect(() => {
    let active = true;
    const init = async () => {
      setScannerState('INITIALIZING');
      const [policyRes, startRes] = await Promise.all([
        safeApiFetch('/api/biometric/policy'),
        safeApiFetch(`/api/attendance/sessions/${session.id}/start`, { method: 'POST', body: JSON.stringify({}) }),
      ]);
      if (!active) return;

      const cleared = Boolean(policyRes.ok && policyRes.data?.providerCleared && policyRes.data?.biometricEnabled);
      setProviderCleared(cleared);
      const readiness = policyRes.data?.localReadiness;
      setLocalReadinessReason(readiness?.reason || 'Local biometric readiness could not be checked.');

      let scannerAcquired = false;
      if (!startRes.ok && startRes.status === 409) {
        setLockConflict(startRes.data?.message || 'Another operator controls this session scanner.');
        setLockHolder(startRes.data?.activeOperator || null);
        if (startRes.data?.code === 'SESSION_PAUSED') setSessionStatus('PAUSED');
      } else if (startRes.ok && startRes.data?.session?.status) {
        setLockConflict(null);
        setLockHolder(null);
        setSessionStatus(startRes.data.session.status);
        scannerAcquired = startRes.data.session.status === 'ACTIVE';
        setLocalModelReady(Boolean(startRes.data?.localVolunteerBiometric?.available));
        setLocalGalleryTemplateCount(Number(startRes.data?.localVolunteerBiometric?.templateCount) || 0);
        setLocalGalleryState(startRes.data?.localVolunteerBiometric?.available ? 'loaded' : 'empty');
        setLocalGalleryReason(startRes.data?.localVolunteerBiometric?.reason || 'GALLERY_NOT_LOADED');
        setLocalGalleryBlockedCadets(Array.isArray(startRes.data?.localVolunteerBiometric?.blockedCadets) ? startRes.data.localVolunteerBiometric.blockedCadets : []);
        if (startRes.data?.operatorLock?.leaseToken) {
          setLeaseToken(startRes.data.operatorLock.leaseToken);
        }
      } else if (!startRes.ok) {
        setCameraError(startRes.status >= 500
          ? 'Attendance scanner service is unavailable. Manual attendance remains available.'
          : (startRes.data?.message || 'Scanner could not start. Manual attendance remains available.'));
      }

      await refreshLiveData();
      let localGalleryAvailable = Boolean(startRes.data?.localVolunteerBiometric?.available);
      const acquiredLeaseToken = startRes.data?.operatorLock?.leaseToken;
      if (scannerAcquired && localVolunteerMode && !localGalleryAvailable && acquiredLeaseToken) {
        const refreshedGallery = await safeApiFetch(`/api/attendance/sessions/${session.id}/gallery/refresh`, {
          method: 'POST', body: JSON.stringify({ leaseToken: acquiredLeaseToken }),
        });
        if (active && refreshedGallery.ok) {
          const gallery = refreshedGallery.data?.localVolunteerBiometric;
          localGalleryAvailable = Boolean(gallery?.available);
          setLocalModelReady(localGalleryAvailable);
          setLocalGalleryTemplateCount(Number(gallery?.templateCount) || 0);
          setLocalGalleryState(localGalleryAvailable ? 'loaded' : 'empty');
          setLocalGalleryReason(gallery?.reason || 'GALLERY_LOAD_FAILED');
          setLocalGalleryBlockedCadets(Array.isArray(gallery?.blockedCadets) ? gallery.blockedCadets : []);
        }
      }
      if (scannerAcquired && (cleared || (isLocalScannerReady({ localMode: localVolunteerMode, readiness }) && localGalleryAvailable))) {
        await startCameraIfPermitted(true);
      }
      else setScannerState('READY_TO_SCAN');
    };
    void init();

    const interval = window.setInterval(() => {
      void refreshLiveData();
    }, 8000);

    return () => {
      active = false;
      window.clearInterval(interval);
      if (resetTimerRef.current) window.clearTimeout(resetTimerRef.current);
      stopCameraStream();
    };
  }, [localVolunteerMode, refreshLiveData, session.id, startCameraIfPermitted, stopCameraStream]);

  useEffect(() => {
    if (!leaseToken || sessionStatus !== 'ACTIVE') return;
    const heartbeatTimer = window.setInterval(async () => {
      const res = await safeApiFetch(`/api/attendance/sessions/${session.id}/heartbeat`, {
        method: 'POST',
        body: JSON.stringify({ leaseToken }),
      });
      if (!res.ok && res.status === 409) {
        setLockConflict(res.data?.message || 'Operator lock expired or superseded.');
        setLeaseToken(null);
      }
    }, 60_000);
    return () => window.clearInterval(heartbeatTimer);
  }, [leaseToken, session.id, sessionStatus]);

  const scheduleAutoReady = useCallback(() => {
    if (resetTimerRef.current) window.clearTimeout(resetTimerRef.current);
    resetTimerRef.current = window.setTimeout(() => {
      setScannerState('READY_TO_SCAN');
      setActiveChallengePrompt('');
      setLastMatched(null);
    }, SUCCESS_CONFIRMATION_MS);
  }, []);

  const handlePauseToggle = async () => {
    setBusyAction(true);
    try {
      const endpoint = sessionStatus === 'PAUSED'
        ? `/api/attendance/sessions/${session.id}/resume`
        : `/api/attendance/sessions/${session.id}/pause`;
      const res = await safeApiFetch(endpoint, { method: 'POST', body: JSON.stringify({}) });
      if (res.ok && res.data?.session?.status) {
        setSessionStatus(res.data.session.status);
        if (res.data.session.status === 'PAUSED') {
          setLeaseToken(null);
          stopCameraStream();
        } else {
          setLocalModelReady(Boolean(res.data?.localVolunteerBiometric?.available));
          setLocalGalleryTemplateCount(Number(res.data?.localVolunteerBiometric?.templateCount) || 0);
          setLocalGalleryState(res.data?.localVolunteerBiometric?.available ? 'loaded' : 'empty');
          setLocalGalleryReason(res.data?.localVolunteerBiometric?.reason || 'GALLERY_NOT_LOADED');
          setLocalGalleryBlockedCadets(Array.isArray(res.data?.localVolunteerBiometric?.blockedCadets) ? res.data.localVolunteerBiometric.blockedCadets : []);
          if (res.data?.operatorLock?.leaseToken) setLeaseToken(res.data.operatorLock.leaseToken);
          await startCameraIfPermitted(providerCleared || (localVolunteerMode && Boolean(res.data?.localVolunteerBiometric?.available)), selectedDeviceId || undefined);
        }
        onSessionUpdated();
      } else if (!res.ok && res.status === 409) {
        setLockConflict(res.data?.message || 'Unable to change session state.');
      }
    } finally {
      setBusyAction(false);
    }
  };

  const handleEndSession = async () => {
    if (busyAction) return;
    setBusyAction(true);
    setManualFeedback('');
    try {
      stopCameraStream();
      const res = await safeApiFetch(`/api/attendance/sessions/${session.id}/end`, { method: 'POST' });
      if (res.ok) {
        stopCameraStream();
        setSessionStatus('CLOSED');
        onSessionUpdated();
        onClose();
        onOpenReport?.(session.id);
      } else {
        setCameraRestartRequired(true);
        setManualFeedback(res.data?.message || `Attendance could not be ended (HTTP ${res.status}). Check the connection and retry.`);
        try { await refreshLiveData(); } catch {
          setManualFeedback((message) => `${message} Session state could not be refreshed; verify the session before restarting the camera.`);
        }
      }
    } catch (error) {
      setCameraRestartRequired(true);
      setManualFeedback(error instanceof Error ? `Attendance could not be ended: ${error.message}` : 'Attendance could not be ended. Check the connection and retry.');
      try { await refreshLiveData(); } catch {
        setManualFeedback((message) => `${message} Session state could not be refreshed; verify the session before restarting the camera.`);
      }
    } finally {
      setBusyAction(false);
    }
  };

  const handleRestartCamera = async () => {
    if (busyAction) return;
    if (sessionStatus !== 'ACTIVE') {
      setManualFeedback('The session is not active. Resume it before restarting the camera.');
      return;
    }
    setBusyAction(true);
    setCameraError(null);
    setManualFeedback('');
    try {
      await startCameraIfPermitted(providerCleared || (localVolunteerMode && localModelReady), selectedDeviceId || undefined);
      if (streamRef.current) setCameraRestartRequired(false);
      else setCameraRestartRequired(true);
    } finally {
      setBusyAction(false);
    }
  };

  const releaseScannerLease = async () => {
    if (busyAction) return;
    setBusyAction(true);
    try {
      const result = await safeApiFetch(`/api/attendance/sessions/${session.id}/release-lock`, { method: 'POST' });
      if (result.ok) {
        setLockConflict(null); setLockHolder(null); setLeaseToken(null); stopCameraStream();
        setManualFeedback(result.data?.message || 'Scanner lease released; session remains open.');
      } else setManualFeedback(result.data?.message || `Unable to release scanner lease (HTTP ${result.status}).`);
    } catch (error) {
      setManualFeedback(error instanceof Error ? error.message : 'Unable to release scanner lease.');
    } finally { setBusyAction(false); }
  };

  const openFullscreen = async () => {
    setFullscreenError('');
    try {
      if (scannerShellRef.current?.requestFullscreen) await scannerShellRef.current.requestFullscreen();
      else setFullscreenError('Fullscreen mode is not available in this browser.');
    } catch {
      setFullscreenError('Fullscreen was blocked. Use the browser full-screen shortcut or continue in this window.');
    }
  };

  const handleManualMark = async (cadet: RosterCadet) => {
    if (busyAction || sessionStatus !== 'ACTIVE') return;
    setBusyAction(true);
    setManualFeedback('');
    try {
      const existingStatus = cadet.attendanceStatus;
      const correctionReason = existingStatus && existingStatus !== 'PRESENT' && existingStatus !== 'MANUAL_PRESENT'
        ? window.prompt('Enter the reason for correcting this attendance record (at least 8 characters):')?.trim()
        : undefined;
      if (existingStatus && existingStatus !== 'PRESENT' && existingStatus !== 'MANUAL_PRESENT' && (!correctionReason || correctionReason.length < 8)) {
        setManualFeedback('A correction reason of at least 8 characters is required. No change was saved.');
        return;
      }
      const res = await safeApiFetch(`/api/attendance/sessions/${session.id}/mark`, {
        method: 'PATCH',
        body: JSON.stringify({ cadetId: cadet.id, status: 'PRESENT', correctionReason }),
      });
      if (res.ok && res.data?.success) {
        if (soundEnabled) playSubtleSuccessTone();
        const nowStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        setLastMatched({
          fullName: cadet.fullName,
          regimentalNumber: cadet.regimentalNumber,
          platoonName: cadet.platoonName || 'Assigned Platoon',
          time: nowStr,
          verificationStatus: 'MANUAL_VERIFIED',
          faceToPresentMs: null,
        });
        setRecentScans((prev) => [
          { id: cadet.id, fullName: cadet.fullName, regimentalNumber: cadet.regimentalNumber, platoonName: cadet.platoonName || '-', time: nowStr, method: 'MANUAL' },
          ...prev.slice(0, 5),
        ]);
        setScannerState(cadet.attendanceStatus === 'PRESENT' ? 'ALREADY_MARKED' : 'SUCCESS');
        setManualFeedback(`${cadet.fullName} marked present manually.`);
        await refreshLiveData();
        onSessionUpdated();
        scheduleAutoReady();
      } else {
        setManualFeedback(attendanceMarkFeedback({ status: res.status, data: res.data }));
        if (res.data?.code === 'ALREADY_MARKED') await refreshLiveData();
      }
    } catch (error) {
      setManualFeedback(attendanceMarkFeedback({ data: { message: error instanceof Error ? error.message : undefined } }));
    } finally {
      setBusyAction(false);
    }
  };

  useEffect(() => {
    if (!localVolunteerMode || !localModelReady || !cameraStream || sessionStatus !== 'ACTIVE' || manualDrawerOpen) return;
    const timer = window.setInterval(async () => {
      const video = videoRef.current;
      if (scanInFlightRef.current || busyAction || scannerState !== 'READY_TO_SCAN' || !video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
      scanInFlightRef.current = true;
      setScannerState('FACE_DETECTED');
      setScanFailureTitle('');
      let frameDiagnosticRecorded = false;
      try {
        const captureFrame = async (): Promise<Blob> => {
          const canvas = document.createElement('canvas');
          canvas.width = video.videoWidth; canvas.height = video.videoHeight;
          const context = canvas.getContext('2d');
          if (!context || !canvas.width || !canvas.height) throw new Error('Camera frame is not ready.');
          context.drawImage(video, 0, 0, canvas.width, canvas.height);
          return new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Unable to capture scan frame.')), 'image/jpeg', 0.88));
        };
        const postChallengeFrame = async (path: string, frame: Blob) => {
          const form = new FormData();
          if (!leaseToken) throw new Error('Scanner lease is unavailable. Reopen the active session to acquire scanner control.');
          form.append('leaseToken', leaseToken);
          form.append('frame', frame, 'challenge.jpg');
          frameDiagnosticRecorded = false;
          const startedAt = performance.now();
          const response = await fetch(resolveApiUrl(path), {
            method: 'POST', headers: { Authorization: `Bearer ${getAuthToken() || ''}` }, body: form,
          });
          const data = await response.json().catch(() => ({}));
          const code = String(data?.code || data?.diagnostics?.verdict || 'ACTIVE_LIVENESS_UNAVAILABLE');
          appendLocalFrameDiagnostic(data?.diagnostics, code, performance.now() - startedAt, data?.state || (path.endsWith('/start') ? 'PROMPTED' : 'WAITING_FOR_BLINK'));
          frameDiagnosticRecorded = true;
          if (!response.ok || !data?.success) throw Object.assign(new Error(data?.message || 'Active liveness verification failed.'), { code, diagnostics: data?.diagnostics });
          return data;
        };
        setActiveChallengePrompt('Checking one centered, live face…');
        const initialFrame = await captureFrame();
        const challenge = await postChallengeFrame(`/api/attendance/sessions/${session.id}/active-liveness/start`, initialFrame);
        let activeChallengeId: string | undefined = challenge.action === 'OFF' ? undefined : challenge.challengeId;
        if (activeChallengeId) {
          const action = activeLivenessPrompt(challenge.action);
          setActiveChallengePrompt(action);
          const deadline = performance.now() + Math.min(Number(challenge.windowMs) || 2000, 2000);
          let passed = false;
          while (performance.now() <= deadline) {
            const challengeFrame = await captureFrame();
            const result = await postChallengeFrame(`/api/attendance/sessions/${session.id}/active-liveness/${encodeURIComponent(activeChallengeId)}/frame`, challengeFrame);
            if (result.state === 'CHALLENGE_PASSED') { passed = true; break; }
            await new Promise((resolve) => window.setTimeout(resolve, 70));
          }
          if (!passed) throw Object.assign(new Error('No blink detected in time. Please try again.'), { code: 'BLINK_NOT_DETECTED' });
        }
        const captured: Blob[] = [];
        for (let index = 0; index < scanFrameCount; index++) {
          captured.push(await captureFrame());
          if (index < scanFrameCount - 1) await new Promise((resolve) => window.setTimeout(resolve, SCAN_FRAME_GAP_MS));
        }
        setScannerState('VERIFYING');
        const form = new FormData();
        if (!leaseToken) throw new Error('Scanner lease is unavailable. Reopen the active session to acquire scanner control.');
        form.append('leaseToken', leaseToken);
        if (activeChallengeId) form.append('activeChallengeId', activeChallengeId);
        captured.forEach((frame, index) => form.append('frames', frame, `scan-${index + 1}.jpg`));
        const response = await fetch(resolveApiUrl(`/api/attendance/sessions/${session.id}/scan`), {
          method: 'POST', headers: { Authorization: `Bearer ${getAuthToken() || ''}` }, body: form,
        });
        const contentType = response.headers.get('content-type') || '';
        if (!contentType.toLowerCase().includes('application/json')) {
          throw new Error('Face verification service returned an invalid response. Use manual attendance and check the service.');
        }
        const data = await response.json();
        if (showLocalDiagnostics && Array.isArray(data?.diagnostics)) {
          for (const diagnostic of data.diagnostics) appendLocalFrameDiagnostic(diagnostic, diagnostic?.verdict || data?.code || 'SCAN_FRAME', diagnostic?.roundTripMs || 0, activeChallengeId ? 'CHALLENGE_PASSED' : 'NOT_REQUIRED');
        }
        let confirmationResetScheduled = false;
        if (response.ok && data?.success && data?.record?.cadet) {
          const cadet = data.record.cadet;
          const faceToPresentMs = Number.isFinite(data?.faceToPresentMs)
            ? Number(data.faceToPresentMs)
            : (Array.isArray(data?.diagnostics) ? data.diagnostics.find((row: any) => Number.isFinite(row?.faceToPresentMs))?.faceToPresentMs ?? null : null);
          const now = new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit' });
          setLastMatched({ fullName: cadet.fullName, regimentalNumber: cadet.regimentalNumber, platoonName: cadet.platoonName || 'Assigned Platoon', time: now, verificationStatus: 'SERVER_VERIFIED', faceToPresentMs });
          setRecentScans((previous) => [{ id: cadet.regimentalNumber, fullName: cadet.fullName, regimentalNumber: cadet.regimentalNumber, platoonName: cadet.platoonName || '-', time: now, method: 'FACE' }, ...previous.slice(0, 5)]);
          setManualFeedback('');
          setScannerState('SUCCESS');
          scheduleAutoReady();
          confirmationResetScheduled = true;
          if (soundEnabled) playSubtleSuccessTone();
          await refreshLiveData(); onSessionUpdated();
        } else if (data?.code === 'ALREADY_MARKED' || data?.duplicate) {
          setScannerState('ALREADY_MARKED');
          await refreshLiveData();
        } else if (['LIVENESS_FAILED', 'SPOOF_SUSPECTED', 'BLINK_NOT_DETECTED', 'BLINK_TOO_EARLY'].includes(data?.code)) {
          setScanFailureTitle(scannerFailureTitle(data?.code));
          setManualFeedback(data?.message || 'Spoof suspected or blink not detected. No attendance was written.'); setScannerState('LIVENESS_FAILURE');
        } else if (data?.code === 'FACE_CHANGED_DURING_CHALLENGE') {
          setScanFailureTitle(scannerFailureTitle(data?.code));
          setManualFeedback(data?.message || 'Face changed during challenge. One cadet must stay centered.'); setScannerState('UNKNOWN_FACE');
        } else if (data?.code === 'MULTIPLE_FACES') {
          setScanFailureTitle(scannerFailureTitle(data?.code));
          setManualFeedback(data?.message || 'Multiple faces detected. Scan one cadet at a time.'); setScannerState('UNKNOWN_FACE');
        } else if (data?.code === 'NOT_ENROLLED') {
          setScanFailureTitle(scannerFailureTitle(data?.code));
          setManualFeedback(data?.message || 'This face is not enrolled. Use manual attendance.'); setScannerState('UNKNOWN_FACE');
        } else {
          setScanFailureTitle(scannerFailureTitle(data?.code || 'NO_MATCH'));
          setManualFeedback(data?.message || 'No confident identity match. Use manual attendance if needed.'); setScannerState('UNKNOWN_FACE');
        }
        if (!confirmationResetScheduled) scheduleAutoReady();
      } catch (error: any) {
        if (!frameDiagnosticRecorded) appendLocalFrameDiagnostic(error?.diagnostics, error?.code || 'SCAN_REQUEST_FAILED', 0, error?.code || 'CHALLENGE_FAILED');
        setScanFailureTitle(scannerFailureTitle(error?.code || 'SCAN_REQUEST_FAILED'));
        setManualFeedback(activeLivenessFailureMessage(error?.code) || (error instanceof TypeError
          ? 'Face service or network is unavailable. Check the service and use manual attendance.'
          : error instanceof Error ? error.message : 'Face scan failed. Manual attendance remains available.'));
        setScannerState(['BLINK_NOT_DETECTED', 'BLINK_TOO_EARLY', 'SPOOF_SUSPECTED'].includes(error?.code) ? 'LIVENESS_FAILURE' : 'UNKNOWN_FACE'); scheduleAutoReady();
      } finally { scanInFlightRef.current = false; }
    }, SCAN_POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [busyAction, cameraStream, leaseToken, localModelReady, localVolunteerMode, manualDrawerOpen, onSessionUpdated, refreshLiveData, scheduleAutoReady, scannerState, session.id, sessionStatus, soundEnabled, showLocalDiagnostics, scanFrameCount]);

  // Local development simulator ONLY (never runs biometric acceptance on staging/production)
  const triggerLocalSimulationState = (target: 'VERIFIED' | 'ALREADY_MARKED' | 'UNKNOWN' | 'LIVENESS') => {
    if (!isLocalDevHost) return;
    const result = {
      VERIFIED: 'would match a synthetic fixture',
      ALREADY_MARKED: 'would return an already-marked result',
      UNKNOWN: 'would reject an unknown identity',
      LIVENESS: 'would reject a liveness failure',
    }[target];
    setManualFeedback(`SIMULATION ONLY — ${result}. No face was recognized and no attendance was recorded.`);
  };

  const copy = SCANNER_COPY[scannerState];
  const filteredRoster = roster.filter((c) => {
    const q = rosterSearch.trim().toLowerCase();
    if (!q) return true;
    return [c.fullName, c.regimentalNumber, c.collegeRollNumber || ''].some((v) => v.toLowerCase().includes(q));
  });
  const remainingCadets = roster.filter((cadet) => cadet.attendanceStatus !== 'PRESENT' && cadet.attendanceStatus !== 'MANUAL_PRESENT');

  return (
    <div className="circular-scanner-backdrop" role="dialog" aria-modal="true" aria-label="Attendance Scanner Station">
      <div ref={scannerShellRef} className="circular-scanner-shell">
        <header className="circular-scanner-header">
          <div>
            <div style={{ fontSize: '0.72rem', letterSpacing: '0.08em', color: '#86efac', fontWeight: 700 }}>
              NCC ATTENDANCE STATION · {sessionStatus}
            </div>
            <h2 style={{ margin: '0.15rem 0 0', fontSize: '1.1rem', color: '#f8fafc' }}>{session.title}</h2>
            <div style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
              {session.activity} · {session.targetPlatoon || 'Unit Contingent'}
            </div>
          </div>

          <div className="circular-scanner-header-actions">
            <button type="button" onClick={() => { stopCameraStream(); setManualDrawerOpen(true); }} className="btn-secondary btn-sm circular-scanner-manual-action">
              <ClipboardCheck size={14} /> Switch to Manual
            </button>
            <button type="button" onClick={() => void openFullscreen()} className="btn-secondary btn-sm" aria-label="Enter full-screen scanner mode">Full screen</button>
            <button
              type="button"
              onClick={() => setSoundEnabled((s) => !s)}
              className="btn-secondary btn-sm"
              style={{ background: '#17202e', color: '#cbd5e1', borderColor: '#2c3a4f' }}
              title={soundEnabled ? 'Mute chime' : 'Enable chime'}
            >
              {soundEnabled ? <Volume2 size={14} /> : <VolumeX size={14} />}
            </button>
            <button
              type="button"
              onClick={handlePauseToggle}
              disabled={busyAction || sessionStatus === 'CLOSED'}
              className="btn-secondary btn-sm"
              style={{ background: '#17202e', color: '#fcd34d', borderColor: '#3f3520', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
            >
              {sessionStatus === 'PAUSED' ? <Play size={14} /> : <Pause size={14} />}
              <span>{sessionStatus === 'PAUSED' ? 'Resume' : 'Pause'}</span>
            </button>
            <button
              type="button"
              onClick={() => setConfirmEnd(true)}
              disabled={busyAction || sessionStatus === 'CLOSED'}
              className="btn-primary btn-sm"
              style={{ background: '#b91c1c', borderColor: '#dc2626', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
            >
              <Square size={13} />
              <span>End Attendance</span>
            </button>
            <button
              type="button"
              onClick={() => { stopCameraStream(); onClose(); }}
              style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', padding: '0.3rem' }}
              aria-label="Close scanner"
              title="Close scanner"
            >
              <X size={20} />
            </button>
          </div>
        </header>

        {confirmEnd && (
          <div role="alertdialog" aria-modal="true" aria-labelledby="end-attendance-title" className="scanner-confirm-backdrop">
            <div className="scanner-confirm-card">
              <h3 id="end-attendance-title">End this attendance session?</h3>
              <p>The camera will stop immediately. The server will close the session and finalize its report.</p>
              <div className="scanner-confirm-actions">
                <button type="button" className="btn-secondary" onClick={() => setConfirmEnd(false)} disabled={busyAction}>Continue attendance</button>
                <button type="button" className="btn-primary" onClick={() => { setConfirmEnd(false); void handleEndSession(); }} disabled={busyAction}>{busyAction ? 'Closing…' : 'Confirm end attendance'}</button>
              </div>
            </div>
          </div>
        )}

        {lockConflict && (
          <div style={{ background: '#3b1d1d', color: '#fecaca', padding: '0.7rem 1.35rem', fontSize: '0.84rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <ShieldAlert size={16} />
            <span>{lockConflict} Scanner control is limited to one operator. The lease lasts 5 minutes and renews every 60 seconds while its owner is active.</span>
            {(user?.role === 'ADMIN_ANO' || lockHolder?.id === user?.id) && (
              <button type="button" className="btn-secondary btn-sm" onClick={() => void releaseScannerLease()} disabled={busyAction}>
                {busyAction ? 'Releasing…' : user?.role === 'ADMIN_ANO' && lockHolder?.id !== user?.id ? 'Release operator lease (ANO)' : 'Release my scanner lease'}
              </button>
            )}
          </div>
        )}
        {!lockConflict && leaseToken && (
          <div style={{ padding: '0.35rem 1.35rem', display: 'flex', justifyContent: 'flex-end' }}>
            <button type="button" className="btn-secondary btn-sm" onClick={() => void releaseScannerLease()} disabled={busyAction}>Release my scanner lease</button>
          </div>
        )}
        {manualFeedback && <div role="status" aria-live="polite" style={{ background: '#17202e', color: '#e2e8f0', padding: '0.65rem 1.35rem', fontSize: '0.84rem' }}>
          {manualFeedback}
          {cameraRestartRequired && <button type="button" className="btn-secondary btn-sm" style={{ marginLeft: '0.7rem' }} onClick={() => void handleRestartCamera()} disabled={busyAction || sessionStatus !== 'ACTIVE'} title={sessionStatus !== 'ACTIVE' ? 'Resume the session before restarting the camera.' : 'Restart the scanner camera'}>
            {busyAction ? 'Restarting camera…' : 'Restart camera'}
          </button>}
        </div>}
        {fullscreenError && <div role="status" style={{ padding: '0.4rem 1.35rem', color: '#fcd34d' }}>{fullscreenError}</div>}
        {!window.isSecureContext && !isLocalDevHost && <div role="note" className="scanner-https-note">Camera access from another device requires HTTPS. Open this page through the college PC’s HTTPS address or use manual attendance.</div>}

        <div className="circular-scanner-body">
          {/* Left: Large Circular Camera Viewport */}
          <div className="circular-viewport-stage">
            <div className="circular-ring-wrapper">
              <div className={`circular-ring-border ${copy.ringClass}`} />
              <div className="circular-camera-mask">
                {cameraStream ? (
                  <video ref={videoRef} autoPlay playsInline muted className="circular-camera-video" />
                ) : (
                  <div style={{ textAlign: 'center', padding: '1.5rem', color: '#94a3b8' }}>
                    {scannerState === 'SUCCESS' ? (
                      <CheckCircle2 size={54} color="#22c55e" />
                    ) : scannerState === 'LIVENESS_FAILURE' || scannerState === 'UNKNOWN_FACE' ? (
                      <XCircle size={54} color="#ef4444" />
                    ) : scannerState === 'ALREADY_MARKED' ? (
                      <AlertTriangle size={50} color="#f59e0b" />
                    ) : (
                      <Camera size={46} color="#64748b" />
                    )}
                    <div style={{ marginTop: '0.65rem', fontSize: '0.78rem', lineHeight: 1.45 }}>
                      {(providerCleared || (localVolunteerMode && localReadinessReason === 'READY'))
                        ? cameraError || (localVolunteerMode && localGalleryState === 'empty' ? (localGalleryBlockedCadets.length
                          ? localGalleryBlockedCadets.map((cadet) => `${cadet.regimentalNumber} — ${cadet.fullName} ${cadet.reason}.`).join(' ')
                          : localGalleryReason === 'NO_CADETS_IN_AUTHORIZED_SESSION_SCOPE'
                            ? 'No eligible cadets are in this session’s platoon and your current assignment scope. Cadets outside that scope are intentionally hidden.'
                            : localGalleryReason === 'LOCAL_KEYRING_UNAVAILABLE'
                              ? 'The local encryption keyring is unavailable. Restore the same local keyring used during enrollment, then reopen the scanner.'
                              : localGalleryReason === 'GALLERY_LOAD_FAILED'
                                ? 'The local face service could not load the session gallery. Check the service health and retry.'
                                : 'No active face templates are loaded for cadets in this authorized session roster. Check enrollment and consent status.') : 'Camera preview standing by')
                        : localVolunteerMode
                          ? `Local biometric unavailable: ${localReadinessReason}${localReadinessReason === 'READY' && !localModelReady ? ' ' + (localGalleryBlockedCadets.length ? localGalleryBlockedCadets.map((cadet) => `${cadet.regimentalNumber} — ${cadet.fullName} ${cadet.reason}.`).join(' ') : localGalleryReason === 'NO_CADETS_IN_AUTHORIZED_SESSION_SCOPE' ? 'No eligible cadets are in this session’s platoon and your current assignment scope; out-of-scope cadets are hidden.' : 'No active face templates are loaded for this authorized session roster.') : ''}`
                          : 'Biometric recognition is disabled because production provider clearance is not enabled. Manual attendance remains available.'}
                    </div>
                  </div>
                )}
                {(scannerState === 'FACE_DETECTED' || scannerState === 'VERIFYING') && <div className="circular-scan-beam" />}
              </div>
            </div>

            <div style={{ textAlign: 'center', maxWidth: '460px' }}>
              <div
                className={scannerState === 'SUCCESS' ? 'scanner-success-confirmation' : undefined}
                role={scannerState === 'SUCCESS' ? 'heading' : undefined}
                aria-level={scannerState === 'SUCCESS' ? 2 : undefined}
                data-testid={scannerState === 'SUCCESS' ? 'scanner-success-confirmation' : 'scanner-state-heading'}
                style={{
                  color: scannerState === 'SUCCESS'
                    ? '#4ade80'
                    : scannerState === 'UNKNOWN_FACE' || scannerState === 'LIVENESS_FAILURE'
                      ? '#fca5a5'
                      : scannerState === 'ALREADY_MARKED' || scannerState === 'VERIFYING'
                        ? '#fcd34d'
                        : '#f8fafc',
                }}
              >
                {scannerState === 'SUCCESS' && lastMatched ? attendanceConfirmation(lastMatched.regimentalNumber, lastMatched.fullName) : (scannerState === 'UNKNOWN_FACE' || scannerState === 'LIVENESS_FAILURE') && scanFailureTitle ? scanFailureTitle : copy.heading}
              </div>
              {scannerState === 'SUCCESS' && lastMatched && <div className="scanner-success-timing" data-testid="face-seen-to-present" aria-live="polite">
                {lastMatched.faceToPresentMs === null
                  ? 'Face seen → attendance saved: timing unavailable (enable local diagnostics)'
                  : `Face seen → attendance saved: ${lastMatched.faceToPresentMs} ms (${(lastMatched.faceToPresentMs / 1000).toFixed(2)} s)`}
              </div>}
              {scannerState !== 'SUCCESS' && activeChallengePrompt && <p data-testid="active-liveness-prompt" aria-live="assertive" style={{ margin: '0.45rem 0 0', color: '#fcd34d', fontWeight: 800, fontSize: '1.25rem' }}>{activeChallengePrompt}</p>}
              <p style={{ margin: '0.35rem 0 0', fontSize: '0.84rem', color: '#94a3b8' }}>
                {localVolunteerMode ? `Local volunteer only: server-side PAD and majority confirmation across ${scanFrameCount} frames. Production biometric attendance remains disabled.` : copy.detail}
              </p>
            </div>

            <div className="circular-quality-pills">
              <span className={`circular-quality-pill ${cameraStream ? 'ok' : 'warn'}`}>
                Camera: {cameraStream ? 'Live' : localVolunteerMode
                  ? localReadinessReason !== 'READY' ? `Manual · ${localReadinessReason}` : lockConflict ? 'Manual · scanner lease held' : localGalleryState === 'empty' ? 'Manual · no enrolled faces in session' : localGalleryState === 'loaded' ? 'Camera ready · not started' : 'Manual · scanner lock unavailable'
                  : `Manual · ${isLocalDevHost ? localReadinessMessage(localReadinessReason) : 'production biometric clearance off'}`}
              </span>
              <span className={`circular-quality-pill ${providerCleared || (localVolunteerMode && localModelReady) ? 'ok' : 'warn'}`}>
                Biometric Provider: {providerCleared ? 'Cleared' : localVolunteerMode ? localReadinessReason === 'READY'
                  ? lockConflict ? `Local service ready · lock held by ${lockHolder?.fullName || 'another operator'}` : localModelReady ? 'Local volunteer · gallery loaded' : localGalleryState === 'empty' ? 'Local service ready · no enrolled faces in session' : 'Local service ready'
                  : `Local unavailable · ${localReadinessReason}` : isLocalDevHost ? `Local unavailable · ${localReadinessReason}` : 'Unavailable · production clearance off'}
              </span>
              <span className="circular-quality-pill">Session: {sessionStatus}</span>
              {localVolunteerMode && <span className="circular-quality-pill" data-testid="session-gallery-count">Session gallery: {localGalleryTemplateCount} enrolled template{localGalleryTemplateCount === 1 ? '' : 's'}</span>}
            </div>

            {showLocalDiagnostics && (
              <section className="scanner-diagnostics" aria-label="Local scan diagnostics">
                <button type="button" className="scanner-diagnostics-toggle" aria-expanded={diagnosticsOpen} onClick={() => setDiagnosticsOpen((open) => !open)}>
                  <span>Diagnostics</span><span>{diagnosticsOpen ? 'Hide' : `Show latest ${localDiagnostics.length}/${LOCAL_DIAGNOSTIC_ROW_LIMIT}`}</span>
                </button>
                {diagnosticsOpen && <div className="scanner-diagnostics-box" role="region" aria-label="Latest scan frame diagnostics">
                  <strong>Local diagnostics only · no frames or embeddings shown</strong>
                  <div className="scanner-diagnostics-table-wrap"><table style={{ width: '100%', marginTop: 8, borderCollapse: 'collapse' }}>
                    <thead><tr>{['Frame', 'Verdict', 'Detect', 'Face px', 'Blur', 'Live', 'Match', 'Margin', 'Round trip', 'Face seen → present', 'Confirm', 'Blink'].map((label) => <th key={label} scope="col" style={{ textAlign: 'left', padding: 4 }}>{label}</th>)}</tr></thead>
                    <tbody>{localDiagnostics.map((row, index) => <tr key={`${index}-${row.verdict}`}>
                      <td style={{ padding: 4 }}>{index + 1}</td><td style={{ padding: 4 }}>{row.verdict}</td>
                      <td style={{ padding: 4 }}>{row.detectionScore?.toFixed(3) ?? '—'}</td>
                      <td style={{ padding: 4 }}>{row.faceWidthPx ?? '—'}×{row.faceHeightPx ?? '—'}</td>
                      <td style={{ padding: 4 }}>{row.blur?.toFixed(1) ?? '—'}</td><td style={{ padding: 4 }}>{row.livenessScore?.toFixed(3) ?? '—'}</td>
                      <td style={{ padding: 4 }}>{row.bestMatchScore?.toFixed(3) ?? '—'}</td><td style={{ padding: 4 }}>{row.margin?.toFixed(3) ?? '—'}</td>
                      <td style={{ padding: 4 }}>{row.roundTripMs} ms</td><td style={{ padding: 4 }}>{row.faceToPresentMs == null ? '—' : `${row.faceToPresentMs} ms`}</td><td style={{ padding: 4 }}>{row.confirmationState}</td><td style={{ padding: 4 }}>{row.blinkState}</td>
                    </tr>)}</tbody>
                  </table></div>
                </div>}
              </section>
            )}

            {cameras.length > 1 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.8rem' }}>
                <label htmlFor="scanner-camera-select" style={{ color: '#94a3b8' }}>Camera:</label>
                <select
                  id="scanner-camera-select"
                  value={selectedDeviceId}
                  onChange={(e) => {
                    setSelectedDeviceId(e.target.value);
                    void startCameraIfPermitted(providerCleared || (localVolunteerMode && localModelReady), e.target.value);
                  }}
                  style={{ background: '#161f2c', color: '#e6edf3', border: '1px solid #2c3a4f', borderRadius: '6px', padding: '0.3rem 0.5rem' }}
                >
                  {cameras.map((cam, idx) => (
                    <option key={cam.deviceId} value={cam.deviceId}>
                      {cam.label || `Camera ${idx + 1}`}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {(scannerState === 'UNKNOWN_FACE' || scannerState === 'LIVENESS_FAILURE') && (
              <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => setScannerState('READY_TO_SCAN')}
                  className="btn-secondary btn-sm"
                  style={{ background: '#1e293b', color: '#f8fafc', borderColor: '#334155', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
                >
                  <RefreshCw size={14} /> Retry
                </button>
                <button
                  type="button"
                  onClick={() => setManualDrawerOpen(true)}
                  className="btn-primary btn-sm"
                  style={{ background: '#15803d', borderColor: '#22c55e', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
                >
                  <ClipboardCheck size={14} /> Manual Fallback
                </button>
              </div>
            )}

            {isLocalDevHost && (
              <div style={{ borderTop: '1px solid #1e293b', paddingTop: '0.75rem', width: '100%', textAlign: 'center' }}>
                <div style={{ fontSize: '0.7rem', color: '#94a3b8', marginBottom: '0.45rem' }}>
                  LOCAL DEV SYNTHETIC FIXTURE PREVIEW (NOT REAL RECOGNITION)
                </div>
                <div style={{ display: 'flex', justifyContent: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                  <button type="button" onClick={() => triggerLocalSimulationState('VERIFIED')} className="btn-secondary btn-sm">Simulation only: preview match state</button>
                  <button type="button" onClick={() => triggerLocalSimulationState('ALREADY_MARKED')} className="btn-secondary btn-sm">Simulation only: duplicate</button>
                  <button type="button" onClick={() => triggerLocalSimulationState('UNKNOWN')} className="btn-secondary btn-sm">Simulation only: unknown</button>
                  <button type="button" onClick={() => triggerLocalSimulationState('LIVENESS')} className="btn-secondary btn-sm">Simulation only: liveness failure</button>
                </div>
              </div>
            )}
          </div>

          {/* Right: Telemetry, Last Scan, Recent Scans & Authorized Manual Roster */}
          <div className="circular-side-panel">
            <div className="circular-panel-card">
              <div className="circular-stat-grid">
                <div className="circular-stat-box">
                  <div style={{ fontSize: '0.7rem', color: '#94a3b8' }}>EXPECTED</div>
                  <div style={{ fontSize: '1.35rem', fontWeight: 800, color: '#e2e8f0' }}>{stats.expected}</div>
                </div>
                <div className="circular-stat-box">
                  <div style={{ fontSize: '0.7rem', color: '#86efac' }}>PRESENT</div>
                  <div style={{ fontSize: '1.35rem', fontWeight: 800, color: '#22c55e' }}>{stats.present}</div>
                </div>
                <div className="circular-stat-box">
                  <div style={{ fontSize: '0.7rem', color: '#fcd34d' }}>REMAINING</div>
                  <div style={{ fontSize: '1.35rem', fontWeight: 800, color: '#f59e0b' }}>{stats.remaining}</div>
                </div>
              </div>
            </div>

            {lastMatched && (
              <div className="circular-panel-card" style={{ borderColor: '#166534', background: '#0e1b16' }}>
                <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#4ade80' }}>LATEST CONFIRMATION</div>
                <div style={{ fontSize: '1rem', fontWeight: 700, marginTop: '0.2rem' }}>{attendanceConfirmation(lastMatched.regimentalNumber, lastMatched.fullName)}</div>
                {lastMatched.faceToPresentMs !== null && <div style={{ fontSize: '0.82rem', color: '#86efac', marginTop: '0.2rem' }}>{lastMatched.faceToPresentMs} ms ({(lastMatched.faceToPresentMs / 1000).toFixed(2)} s) face seen → saved</div>}
                <div style={{ fontSize: '0.8rem', color: '#cbd5e1' }}>
                  {lastMatched.regimentalNumber} · {lastMatched.platoonName}
                </div>
                <div style={{ fontSize: '0.75rem', color: '#94a3b8', marginTop: '0.25rem' }}>
                  {lastMatched.time} · {lastMatched.verificationStatus}
                </div>
              </div>
            )}

            <div className="circular-panel-card" aria-label="Remaining cadets">
              <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#fcd34d', marginBottom: '0.45rem' }}>REMAINING CADETS ({remainingCadets.length})</div>
              <div className="scanner-remaining-list">
                {remainingCadets.length ? remainingCadets.map((cadet) => <div key={cadet.id}>{cadet.fullName} <span>{cadet.regimentalNumber}</span></div>) : <div>All eligible cadets are marked present.</div>}
              </div>
            </div>

            <div className="circular-panel-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem' }}>
                <span style={{ fontSize: '0.8rem', fontWeight: 700, color: '#cbd5e1' }}>
                  AUTHORIZED MANUAL FALLBACK ROSTER
                </span>
                <button
                  type="button"
                  onClick={() => setManualDrawerOpen((v) => !v)}
                  style={{ background: 'none', border: 'none', color: '#86efac', fontSize: '0.75rem', cursor: 'pointer' }}
                >
                  {manualDrawerOpen ? 'Compact' : 'Expand'}
                </button>
              </div>
              <input
                type="search"
                placeholder="Search cadet name / regimental no..."
                value={rosterSearch}
                onChange={(e) => setRosterSearch(e.target.value)}
                style={{
                  width: '100%',
                  background: '#0c1118',
                  color: '#e6edf3',
                  border: '1px solid #293548',
                  borderRadius: '6px',
                  padding: '0.45rem 0.65rem',
                  fontSize: '0.82rem',
                  marginBottom: '0.6rem',
                }}
              />
              <div style={{ maxHeight: manualDrawerOpen ? '280px' : '170px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                {filteredRoster.length === 0 ? (
                  <div style={{ fontSize: '0.8rem', color: '#64748b', textAlign: 'center', padding: '0.8rem' }}>
                    No eligible cadets match your filter.
                  </div>
                ) : (
                  filteredRoster.map((cadet) => {
                    const marked = cadet.attendanceStatus === 'PRESENT' || cadet.attendanceStatus === 'MANUAL_PRESENT';
                    return (
                      <div
                        key={cadet.id}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: '0.5rem',
                          padding: '0.45rem 0.6rem',
                          borderRadius: '8px',
                          background: '#0c1118',
                          border: '1px solid #1e293b',
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: '0.82rem', fontWeight: 600, color: '#f1f5f9', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {cadet.fullName}
                          </div>
                          <div style={{ fontSize: '0.72rem', color: '#94a3b8' }}>
                            {cadet.regimentalNumber} · {cadet.platoonName || 'Unassigned'}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={busyAction || marked || sessionStatus !== 'ACTIVE'}
                          onClick={() => handleManualMark(cadet)}
                          className="btn-primary btn-sm"
                          style={{
                            padding: '0.28rem 0.55rem',
                            fontSize: '0.73rem',
                            background: marked ? '#14532d' : '#1d4ed8',
                            borderColor: marked ? '#22c55e' : '#3b82f6',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.25rem',
                            flexShrink: 0,
                          }}
                        >
                          <UserCheck size={12} />
                          <span>{marked ? 'Present' : 'Mark'}</span>
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {recentScans.length > 0 && (
              <div className="circular-panel-card">
                <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#94a3b8', marginBottom: '0.45rem' }}>
                  RECENT ACTIVITY
                </div>
                {recentScans.map((entry) => (
                  <div key={`${entry.id}-${entry.time}`} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.76rem', padding: '0.25rem 0', borderBottom: '1px solid #1e293b' }}>
                    <span>{attendanceConfirmation(entry.regimentalNumber, entry.fullName)}</span>
                    <span style={{ color: '#86efac' }}>{entry.time} · {entry.method}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
