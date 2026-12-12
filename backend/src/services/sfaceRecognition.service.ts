import { createHash } from 'crypto';
import { SFACE_DESCRIPTOR_FORMAT } from './biometricCrypto.service';

/** Exact local YuNet/SFace/MiniFAS artifact set from the pinned downloader. */
export const SFACE_PROVIDER_ID = 'local-yunet-sface-minifasnet';
export const SFACE_MODEL_NAME = 'opencv-yunet-sface-dual-minifasnet';
export const SFACE_MODEL_VERSION = [
  'yunet-2023mar-sha256-8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4',
  'sface-2021dec-sha256-0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79',
  'minifasnet-v2-sha256-a367b68e954984687a6c6949d082dbf723d9ec3ac87d66d8e63c86b59c311a51',
  'minifasnet-v1se-sha256-59bac461565dcbb3f147230ab25c4dd2f0fa994adf135a27fcece6108ffcce2d',
].join('+');
export const SFACE_MATCH_MIN = 0.45;
export const SFACE_MARGIN_MIN = 0.08;
export const SFACE_ENROLLMENT_SAMPLE_MIN = 0.60;

export type SFaceRosterTemplate = { cadetId: string; descriptor: number[] };

export const isValidSFaceDescriptor = (descriptor: unknown): descriptor is number[] =>
  Array.isArray(descriptor) && descriptor.length === 128
  && descriptor.every((value) => typeof value === 'number' && Number.isFinite(value))
  && Math.hypot(...descriptor) > 1e-8;

export const cosineSimilarity = (left: number[], right: number[]): number => {
  if (!isValidSFaceDescriptor(left) || !isValidSFaceDescriptor(right)) throw new Error('SFACE_DESCRIPTOR_INVALID');
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < 128; index += 1) {
    dot += left[index] * right[index];
    leftNorm += left[index] * left[index];
    rightNorm += right[index] * right[index];
  }
  const denominator = Math.sqrt(leftNorm * rightNorm);
  if (!Number.isFinite(denominator) || denominator <= 1e-8) throw new Error('SFACE_DESCRIPTOR_INVALID');
  return Math.max(-1, Math.min(1, dot / denominator));
};

export const encryptedTemplateFingerprint = (encryptedTemplate: string): string =>
  createHash('sha256').update(encryptedTemplate, 'utf8').digest('hex');

export const isSFacePayloadCompatible = (payload: {
  modelName: string;
  modelVersion: string;
  descriptorFormat: string;
  captureStatus: string;
  descriptor: number[];
}): boolean => payload.modelName === SFACE_MODEL_NAME
  && payload.modelVersion === SFACE_MODEL_VERSION
  && payload.descriptorFormat === SFACE_DESCRIPTOR_FORMAT
  && payload.captureStatus === 'SERVER_VERIFIED'
  && isValidSFaceDescriptor(payload.descriptor);
