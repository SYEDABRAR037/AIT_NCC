import { createHash } from 'crypto';
import { isValidFaceDescriptor } from '../utils/biometricDescriptor';

/** Stable identifiers retained only to classify historical encrypted records. */
export const FACE_API_PROVIDER_ID = 'local-faceapi-minifasnet';
export const FACE_API_MODEL_NAME = 'vladmandic-face-api-tinyface-landmark68tiny-recognition';
export const FACE_API_DESCRIPTOR_FORMAT = 'face-api-float32-128-v1';
export const FACE_API_DISTANCE_THRESHOLD = 0.58;

export const FACE_API_MODEL_ASSET_SHA256: Readonly<Record<string, string>> = Object.freeze({
  'tiny_face_detector_model-weights_manifest.json': '5d1af4849ac48d5b985f4a9b16010c512353ddd6fcc63d50fd0bc9e9e64296e5',
  'tiny_face_detector_model.bin': 'b7503ce7df31039b1c43316a9b865cab6a70dd748cc602d3fa28b551503c3871',
  'face_landmark_68_tiny_model-weights_manifest.json': '9a1a5dd19fd814fd5095c3cb58f8e0d3193b8c5b9a6715b30a69d559aea31ad4',
  'face_landmark_68_tiny_model.bin': 'b98e9f2f7da76f8a6dda9741a36ed485b224b889d552de2b2c1bb16217f67bfc',
  'face_recognition_model-weights_manifest.json': 'cbaffa501b0b9275a12b63357a6843e7e30c054e1c9151e1a5f879b26e32986b',
  'face_recognition_model.bin': 'b413e420d6840b2775fba32008db6f3cddb07d485967fb42cfcf379c16a8c589',
});

export const FACE_API_MODEL_VERSION = `1.7.15+assets-sha256-${createHash('sha256')
  .update(Object.entries(FACE_API_MODEL_ASSET_SHA256).map(([name, hash]) => `${name}:${hash}`).join('\n'))
  .digest('hex')}`;

export type FaceApiFaceBox = [number, number, number, number];
export type FaceApiRosterTemplate = { cadetId: string; descriptor: number[] };
export type FaceApiRosterMatch =
  | { matched: true; cadetId: string; confidence: number; margin: number; distance: number }
  | { matched: false; reason: 'UNKNOWN_OR_AMBIGUOUS' | 'INVALID_DESCRIPTOR' };

/** Compatibility classification only. This is not used by SFace recognition. */
export function matchFaceApiDescriptor(descriptor: number[], roster: FaceApiRosterTemplate[]): FaceApiRosterMatch {
  if (!isValidFaceDescriptor(descriptor) || roster.length === 0
    || new Set(roster.map((row) => row.cadetId)).size !== roster.length
    || roster.some((row) => !row.cadetId || !isValidFaceDescriptor(row.descriptor))) {
    return { matched: false, reason: 'INVALID_DESCRIPTOR' };
  }
  const ranked = roster.map(({ cadetId, descriptor: template }) => {
    let squared = 0;
    for (let index = 0; index < 128; index += 1) squared += (descriptor[index] - template[index]) ** 2;
    return { cadetId, distance: Math.sqrt(squared) };
  }).sort((left, right) => left.distance - right.distance);
  const accepted = ranked.filter((row) => row.distance <= FACE_API_DISTANCE_THRESHOLD);
  if (accepted.length !== 1) return { matched: false, reason: 'UNKNOWN_OR_AMBIGUOUS' };
  const best = accepted[0];
  return {
    matched: true,
    cadetId: best.cadetId,
    distance: best.distance,
    confidence: Math.max(-1, Math.min(1, 1 - best.distance)),
    margin: ranked.length > 1 ? Math.max(0, Math.min(2, ranked[1].distance - best.distance)) : 2,
  };
}
