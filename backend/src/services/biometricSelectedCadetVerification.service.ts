import { createHash } from 'crypto';
import { prisma } from '../db';
import { OneToOneFrameResult, OneToOneVerificationResult, verifyOneToOne } from './localFaceService.client';
import { evaluateOneToOneConsensus, OneToOneConsensusDecision } from './biometricOneToOneConsensus.service';

export type SelectedCadetEnrollment = {
  id: string;
  cadetId: string;
  status: string;
  revokedAt: Date | null;
  consentGrantId: string | null;
  encryptedTemplate: string | null;
  cadet: { id: string; role: string; status: string };
  consent: null | {
    id: string;
    subjectCadetId: string;
    purpose: string;
    providerType: string;
    revokedAt: Date | null;
  };
};

export class SelectedCadetVerificationError extends Error {
  constructor(public readonly code: string, public readonly statusCode: number) {
    super(code);
    this.name = 'SelectedCadetVerificationError';
  }
}

export type SelectedCadetVerificationDependencies = {
  findEnrollment: (cadetId: string) => Promise<SelectedCadetEnrollment | null>;
  verify: (cadetId: string, encryptedTemplate: string, frames: Buffer[]) => Promise<OneToOneVerificationResult>;
};

const defaultDependencies: SelectedCadetVerificationDependencies = {
  findEnrollment: async (cadetId) => prisma.biometricEnrollment.findUnique({
    where: { cadetId },
    select: {
      id: true,
      cadetId: true,
      status: true,
      revokedAt: true,
      consentGrantId: true,
      encryptedTemplate: true,
      cadet: { select: { id: true, role: true, status: true } },
      consent: { select: { id: true, subjectCadetId: true, purpose: true, providerType: true, revokedAt: true } },
    },
  }) as Promise<SelectedCadetEnrollment | null>,
  verify: verifyOneToOne,
};

export type SelectedCadetVerification = OneToOneConsensusDecision & {
  cadetId: string;
  frames: OneToOneFrameResult[];
  /** Internal-only proof binding. Never serialize this object to the browser. */
  binding: {
    cadetId: string;
    enrollmentId: string;
    consentGrantId: string;
    encryptedTemplateSha256: string;
    purpose: 'ATTENDANCE_1_TO_1';
  };
};

/**
 * Reads one selected cadet's current enrollment only, verifies its linked
 * subject-authored consent, and delegates the encrypted template to the
 * loopback client. This service intentionally has no attendance write path.
 * The caller must provide the authorized IDs from the current session scope.
 */
export async function verifySelectedCadetFace(params: {
  cadetId: string;
  authorizedCadetIds: ReadonlySet<string>;
  frames: Buffer[];
}, dependencies: SelectedCadetVerificationDependencies = defaultDependencies): Promise<SelectedCadetVerification> {
  const { cadetId, authorizedCadetIds, frames } = params;
  if (typeof cadetId !== 'string' || !cadetId.trim() || !authorizedCadetIds?.has(cadetId)) {
    throw new SelectedCadetVerificationError('CADET_OUT_OF_SCOPE', 403);
  }

  const enrollment = await dependencies.findEnrollment(cadetId);
  if (!enrollment || enrollment.cadetId !== cadetId || enrollment.cadet?.id !== cadetId
    || enrollment.cadet.role !== 'CADET' || enrollment.cadet.status !== 'ACTIVE') {
    throw new SelectedCadetVerificationError('ACTIVE_CADET_REQUIRED', 404);
  }
  if (enrollment.status !== 'ENROLLED' || enrollment.revokedAt || !enrollment.encryptedTemplate) {
    throw new SelectedCadetVerificationError('ACTIVE_ENROLLMENT_REQUIRED', 409);
  }
  const consent = enrollment.consent;
  if (!enrollment.consentGrantId || !consent || consent.id !== enrollment.consentGrantId
    || consent.subjectCadetId !== cadetId || consent.providerType !== 'SUBJECT'
    || consent.purpose !== 'ATTENDANCE_1_TO_1' || consent.revokedAt) {
    throw new SelectedCadetVerificationError('ACTIVE_SUBJECT_CONSENT_REQUIRED', 409);
  }

  const result = await dependencies.verify(cadetId, enrollment.encryptedTemplate, frames);
  const consensus = evaluateOneToOneConsensus(result);
  return {
    cadetId,
    frames: result.results,
    ...consensus,
    binding: {
      cadetId,
      enrollmentId: enrollment.id,
      consentGrantId: enrollment.consentGrantId!,
      encryptedTemplateSha256: createHash('sha256').update(enrollment.encryptedTemplate, 'utf8').digest('hex'),
      purpose: 'ATTENDANCE_1_TO_1',
    },
  };
}
