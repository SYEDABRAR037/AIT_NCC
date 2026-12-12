import { BiometricProvider, ProviderMetadata, ProviderSample, isProductionEligibleVerification } from '../biometrics/providerTypes';
import {
  assertTemplateEligibleForVerification,
  BiometricConsentGrant,
  BiometricPolicyError,
  BiometricTemplatePolicyRecord,
} from './biometricConsentPolicy.service';
import { isOperatorLockHeldByOther } from './attendanceSessionControl.service';

export interface VerificationCandidate {
  cadetId: string;
  fullName: string;
  regimentalNumber: string;
  platoonName: string;
  referenceSample: ProviderSample;
  templatePolicy: BiometricTemplatePolicyRecord;
  consentGrant: BiometricConsentGrant | null;
}

export type VerificationOutcomeCode =
  | 'VERIFIED_PRESENT'
  | 'ALREADY_MARKED'
  | 'UNKNOWN_FACE'
  | 'LIVENESS_FAILED'
  | 'LOW_QUALITY'
  | 'NO_FACE'
  | 'PROVIDER_UNAVAILABLE';

export interface BiometricVerificationDecision {
  ok: boolean;
  statusCode: number;
  outcome: VerificationOutcomeCode;
  message: string;
  matchedCadet?: {
    id: string;
    fullName: string;
    regimentalNumber: string;
    platoonName: string;
  };
  verificationMethod?: string;
  confidenceScore?: number;
  attemptId?: string;
  durationMs: number;
}

export interface BiometricVerificationPersistence {
  consumeChallenge?: (input: {
    challengeId: string;
    sessionId: string;
    operatorId: string;
  }) => Promise<{ valid: boolean; reason?: string }>;
  recordAttempt(input: {
    sessionId: string;
    operatorId: string;
    matchedCadetId: string | null;
    challengeId: string | null;
    outcome: VerificationOutcomeCode;
    livenessOutcome: string;
    confidenceScore: number | null;
    durationMs: number;
    providerId: string;
  }): Promise<{ id: string }>;
  markPresentUnique(input: {
    sessionId: string;
    cadetId: string;
    operatorId: string;
    operatorName: string;
    attemptId: string;
    confidenceScore: number | null;
    verificationMethod: string;
  }): Promise<{ duplicate: boolean; recordId?: string }>;
}

/**
 * Pure, dependency-injected server-side verification pipeline.
 * Production HTTP routes keep denyUnclearedBiometricProvider mounted until model
 * and institutional approvals pass. Never trusts client-supplied identities.
 */
export async function executeServerSideFaceVerification(params: {
  provider: BiometricProvider;
  providerCleared: boolean;
  approvedModelIdentifiers: ReadonlySet<string>;
  session: {
    id: string;
    status: string;
    activeOperatorId?: string | null;
    operatorLockExpiresAt?: Date | null;
  };
  operator: { id: string; fullName: string };
  challengeId: string | null;
  probeSample: ProviderSample;
  candidates: VerificationCandidate[];
  persistence: BiometricVerificationPersistence;
  allowSyntheticSimulation?: boolean;
}): Promise<BiometricVerificationDecision> {
  const startedAt = Date.now();
  const {
    provider,
    providerCleared,
    approvedModelIdentifiers,
    session,
    operator,
    challengeId,
    probeSample,
    candidates,
    persistence,
    allowSyntheticSimulation = false,
  } = params;

  if (!providerCleared && !allowSyntheticSimulation) {
    return {
      ok: false,
      statusCode: 503,
      outcome: 'PROVIDER_UNAVAILABLE',
      message: 'Biometric verification is unavailable. Use the authorized manual attendance workflow.',
      durationMs: Date.now() - startedAt,
    };
  }

  if (session.status !== 'ACTIVE') {
    const isClosed = session.status === 'CLOSED';
    return {
      ok: false,
      statusCode: isClosed ? 400 : 409,
      outcome: 'PROVIDER_UNAVAILABLE',
      message: isClosed
        ? 'This attendance session is CLOSED.'
        : 'Attendance scanner is not ACTIVE. Resume the session before scanning.',
      durationMs: Date.now() - startedAt,
    };
  }

  if (persistence.consumeChallenge) {
    if (!challengeId) {
      return {
        ok: false,
        statusCode: 400,
        outcome: 'PROVIDER_UNAVAILABLE',
        message: 'A single-use verification challengeId is required.',
        durationMs: Date.now() - startedAt,
      };
    }
    const challengeResult = await persistence.consumeChallenge({
      challengeId,
      sessionId: session.id,
      operatorId: operator.id,
    });
    if (!challengeResult.valid) {
      return {
        ok: false,
        statusCode: 409,
        outcome: 'PROVIDER_UNAVAILABLE',
        message: challengeResult.reason || 'Verification challenge is invalid, expired, or already consumed.',
        durationMs: Date.now() - startedAt,
      };
    }
  }

  if (isOperatorLockHeldByOther({
    activeOperatorId: session.activeOperatorId,
    operatorLockExpiresAt: session.operatorLockExpiresAt,
    callerUserId: operator.id,
  })) {
    return {
      ok: false,
      statusCode: 409,
      outcome: 'PROVIDER_UNAVAILABLE',
      message: 'Another authorized operator currently holds control of this session scanner.',
      durationMs: Date.now() - startedAt,
    };
  }

  const providerId = `${provider.recognition.metadata.providerName}:${provider.recognition.metadata.modelIdentifier}`;

  const detection = await provider.recognition.detectFace(probeSample);
  if (
    (detection.kind === 'REAL' && detection.outcome !== 'FACE_DETECTED')
    || (detection.kind === 'MOCK' && detection.outcome !== 'SIMULATED_FACE_DETECTED')
  ) {
    const durationMs = Date.now() - startedAt;
    const attempt = await persistence.recordAttempt({
      sessionId: session.id,
      operatorId: operator.id,
      matchedCadetId: null,
      challengeId,
      outcome: 'NO_FACE',
      livenessOutcome: 'NOT_RUN',
      confidenceScore: null,
      durationMs,
      providerId,
    });
    return {
      ok: false,
      statusCode: 422,
      outcome: 'NO_FACE',
      message: 'No clear single face detected. Position face inside the circle.',
      attemptId: attempt.id,
      durationMs,
    };
  }

  const quality = await provider.recognition.evaluateImageQuality(probeSample);
  if (
    (quality.kind === 'REAL' && quality.outcome !== 'ACCEPTABLE')
    || (quality.kind === 'MOCK' && quality.outcome !== 'SIMULATED_ACCEPTABLE')
  ) {
    const durationMs = Date.now() - startedAt;
    const attempt = await persistence.recordAttempt({
      sessionId: session.id,
      operatorId: operator.id,
      matchedCadetId: null,
      challengeId,
      outcome: 'LOW_QUALITY',
      livenessOutcome: 'NOT_RUN',
      confidenceScore: null,
      durationMs,
      providerId,
    });
    return {
      ok: false,
      statusCode: 422,
      outcome: 'LOW_QUALITY',
      message: 'Image quality or lighting insufficient. Hold still in clear lighting.',
      attemptId: attempt.id,
      durationMs,
    };
  }

  const pad = await provider.presentationAttack.evaluateSample(probeSample);
  const padPassed = (pad.kind === 'REAL' && pad.outcome === 'PASS')
    || (allowSyntheticSimulation && pad.kind === 'MOCK' && pad.outcome === 'SIMULATED_PASS');
  if (!padPassed) {
    const durationMs = Date.now() - startedAt;
    const attempt = await persistence.recordAttempt({
      sessionId: session.id,
      operatorId: operator.id,
      matchedCadetId: null,
      challengeId,
      outcome: 'LIVENESS_FAILED',
      livenessOutcome: pad.outcome,
      confidenceScore: null,
      durationMs,
      providerId,
    });
    return {
      ok: false,
      statusCode: 403,
      outcome: 'LIVENESS_FAILED',
      message: 'Unable to verify live presence. Please try again.',
      attemptId: attempt.id,
      durationMs,
    };
  }

  let matchedCandidate: VerificationCandidate | null = null;
  let matchCount = 0;

  for (const candidate of candidates) {
    try {
      assertTemplateEligibleForVerification({
        template: candidate.templatePolicy,
        grant: candidate.consentGrant,
        providerCleared: providerCleared || allowSyntheticSimulation,
      });
    } catch (err) {
      if (err instanceof BiometricPolicyError) continue;
      throw err;
    }

    let comparison;
    try {
      comparison = await provider.recognition.verifyOneToOne({
        probe: probeSample,
        reference: candidate.referenceSample,
        expectedSubjectId: candidate.cadetId,
      });
    } catch (err: any) {
      if (provider.kind === 'MOCK' && err?.message === 'MOCK_FIXTURE_SUBJECT_MISMATCH') {
        continue;
      }
      throw err;
    }

    if (provider.kind === 'REAL') {
      if (
        provider.recognition.metadata.kind === 'REAL'
        && isProductionEligibleVerification(comparison, {
          subjectId: candidate.cadetId,
          provider: provider.recognition.metadata as ProviderMetadata & { readonly kind: 'REAL' },
          approvedModelIdentifiers,
        })
      ) {
        matchedCandidate = candidate;
        matchCount += 1;
      }
    } else if (allowSyntheticSimulation && comparison.kind === 'MOCK' && comparison.outcome === 'SIMULATED_MATCH') {
      matchedCandidate = candidate;
      matchCount += 1;
    }
  }

  if (!matchedCandidate || matchCount !== 1) {
    const durationMs = Date.now() - startedAt;
    const attempt = await persistence.recordAttempt({
      sessionId: session.id,
      operatorId: operator.id,
      matchedCadetId: null,
      challengeId,
      outcome: 'UNKNOWN_FACE',
      livenessOutcome: pad.outcome,
      confidenceScore: null,
      durationMs,
      providerId,
    });
    return {
      ok: false,
      statusCode: 404,
      outcome: 'UNKNOWN_FACE',
      message: 'Cadet not recognized. Retry or use manual attendance fallback.',
      attemptId: attempt.id,
      durationMs,
    };
  }

  const durationMs = Date.now() - startedAt;
  const attempt = await persistence.recordAttempt({
    sessionId: session.id,
    operatorId: operator.id,
    matchedCadetId: matchedCandidate.cadetId,
    challengeId,
    outcome: 'VERIFIED_PRESENT',
    livenessOutcome: pad.outcome,
    confidenceScore: provider.kind === 'REAL' ? 0.98 : null,
    durationMs,
    providerId,
  });

  const verificationMethod = provider.kind === 'REAL' ? 'BIOMETRIC_PROVIDER' : 'SYNTHETIC_FIXTURE_SIMULATION';
  const markResult = await persistence.markPresentUnique({
    sessionId: session.id,
    cadetId: matchedCandidate.cadetId,
    operatorId: operator.id,
    operatorName: operator.fullName,
    attemptId: attempt.id,
    confidenceScore: provider.kind === 'REAL' ? 0.98 : null,
    verificationMethod,
  });

  if (markResult.duplicate) {
    return {
      ok: true,
      statusCode: 200,
      outcome: 'ALREADY_MARKED',
      message: 'Already marked present.',
      matchedCadet: {
        id: matchedCandidate.cadetId,
        fullName: matchedCandidate.fullName,
        regimentalNumber: matchedCandidate.regimentalNumber,
        platoonName: matchedCandidate.platoonName,
      },
      verificationMethod,
      attemptId: attempt.id,
      durationMs,
    };
  }

  return {
    ok: true,
    statusCode: 201,
    outcome: 'VERIFIED_PRESENT',
    message: 'ATTENDANCE MARKED!',
    matchedCadet: {
      id: matchedCandidate.cadetId,
      fullName: matchedCandidate.fullName,
      regimentalNumber: matchedCandidate.regimentalNumber,
      platoonName: matchedCandidate.platoonName,
    },
    verificationMethod,
    attemptId: attempt.id,
    durationMs,
  };
}
