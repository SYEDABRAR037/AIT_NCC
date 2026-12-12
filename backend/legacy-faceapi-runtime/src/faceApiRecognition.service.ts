import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { isValidFaceDescriptor } from './biometricDescriptor';

export const FACE_API_PROVIDER_ID = 'local-faceapi-minifasnet';
export const FACE_API_MODEL_NAME = 'vladmandic-face-api-tinyface-landmark68tiny-recognition';
export const FACE_API_DESCRIPTOR_FORMAT = 'face-api-float32-128-v1';
// The old attendance controller's authoritative 1:N path accepted Euclidean
// distance <= 0.58. The old scanner's 0.52 value was only a UI hint. Retain
// the historical backend value; this is not a substitute for validation on a
// representative, separately approved evaluation set.
export const FACE_API_DISTANCE_THRESHOLD = 0.58;

const ASSETS = [
  ['tiny_face_detector_model-weights_manifest.json', '5d1af4849ac48d5b985f4a9b16010c512353ddd6fcc63d50fd0bc9e9e64296e5'],
  ['tiny_face_detector_model.bin', 'b7503ce7df31039b1c43316a9b865cab6a70dd748cc602d3fa28b551503c3871'],
  ['face_landmark_68_tiny_model-weights_manifest.json', '9a1a5dd19fd814fd5095c3cb58f8e0d3193b8c5b9a6715b30a69d559aea31ad4'],
  ['face_landmark_68_tiny_model.bin', 'b98e9f2f7da76f8a6dda9741a36ed485b224b889d552de2b2c1bb16217f67bfc'],
  ['face_recognition_model-weights_manifest.json', 'cbaffa501b0b9275a12b63357a6843e7e30c054e1c9151e1a5f879b26e32986b'],
  ['face_recognition_model.bin', 'b413e420d6840b2775fba32008db6f3cddb07d485967fb42cfcf379c16a8c589'],
] as const;
export const FACE_API_MODEL_ASSET_SHA256: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(ASSETS.map(([name, hash]) => [name, hash])),
);

const versionDigest = createHash('sha256').update(ASSETS.map(([name, hash]) => `${name}:${hash}`).join('\n')).digest('hex');
export const FACE_API_MODEL_VERSION = `1.7.15+assets-sha256-${versionDigest}`;

export type FaceApiFaceBox = [number, number, number, number];
export type FaceApiFrameEvidence = {
  descriptor: number[];
  faceBox: FaceApiFaceBox;
  detectorScore: number;
  qualityScore: number;
};
export type FaceApiRosterTemplate = { cadetId: string; descriptor: number[] };
export type FaceApiRosterMatch =
  | { matched: true; cadetId: string; confidence: number; margin: number; distance: number }
  | { matched: false; reason: 'UNKNOWN_OR_AMBIGUOUS' | 'INVALID_DESCRIPTOR' };

export class FaceApiRuntimeError extends Error {
  public readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
    this.name = 'FaceApiRuntimeError';
  }
}

export interface FaceApiInferenceAdapter {
  describe(jpeg: Buffer): Promise<FaceApiFrameEvidence>;
}

function modelDirectory(): string {
  return process.env.FACE_API_MODEL_DIR?.trim()
    || path.resolve(path.dirname(require.resolve('@vladmandic/face-api/package.json')), 'model');
}

function verifyModelFiles(directory: string): void {
  for (const [name, expectedHash] of Object.entries(FACE_API_MODEL_ASSET_SHA256)) {
    const file = path.join(directory, name);
    if (!fs.existsSync(file)) throw new FaceApiRuntimeError('FACE_API_MODEL_ASSET_MISSING');
    const digest = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    if (digest !== expectedHash) throw new FaceApiRuntimeError('FACE_API_MODEL_CHECKSUM_INVALID');
  }
}

function isFaceApiRuntimeCleared(): boolean {
  const { isLegacyFaceApiRuntimeEnabled } = require('./runtime-policy.cjs') as {
    isLegacyFaceApiRuntimeEnabled: (env?: NodeJS.ProcessEnv) => boolean;
  };
  return isLegacyFaceApiRuntimeEnabled(process.env);
}

async function createNativeFaceApiAdapter(): Promise<FaceApiInferenceAdapter> {
  if (!isFaceApiRuntimeCleared()) throw new FaceApiRuntimeError('FACE_API_PROVIDER_NOT_CLEARED');
  const directory = modelDirectory();
  verifyModelFiles(directory);

  // Load the pinned TensorFlow Node backend before FaceAPI, as required by its
  // official Node integration. The Node build keeps all inference server-side.
  const tf = require('@tensorflow/tfjs-node');
  const faceapi = require('@vladmandic/face-api/dist/face-api.node.js');
  const packageVersion = require('@vladmandic/face-api/package.json').version;
  if (packageVersion !== '1.7.15' || tf.version?.tfjs !== '4.22.0') {
    throw new FaceApiRuntimeError('FACE_API_RUNTIME_VERSION_MISMATCH');
  }

  await Promise.all([
    faceapi.nets.tinyFaceDetector.loadFromDisk(directory),
    faceapi.nets.faceLandmark68TinyNet.loadFromDisk(directory),
    faceapi.nets.faceRecognitionNet.loadFromDisk(directory),
  ]);

  return {
    async describe(jpeg: Buffer): Promise<FaceApiFrameEvidence> {
      if (!Buffer.isBuffer(jpeg) || jpeg.length < 4 || jpeg.length > 2 * 1024 * 1024) {
        throw new FaceApiRuntimeError('FRAME_SIZE_INVALID');
      }
      const imageSize = jpegDimensions(jpeg);
      if (imageSize.width < 160 || imageSize.height < 160 || imageSize.width > 4096
        || imageSize.height > 4096 || imageSize.width * imageSize.height > 16_000_000) {
        throw new FaceApiRuntimeError('FRAME_DIMENSIONS_INVALID');
      }
      let decoded: any;
      let batched: any;
      try {
        decoded = tf.node.decodeImage(jpeg, 3);
        if (decoded.rank !== 3 || decoded.shape[2] !== 3
          || decoded.shape[0] !== imageSize.height || decoded.shape[1] !== imageSize.width
          || decoded.shape[0] < 160 || decoded.shape[1] < 160
          || decoded.shape[0] > 4096 || decoded.shape[1] > 4096) {
          throw new FaceApiRuntimeError('FRAME_DIMENSIONS_INVALID');
        }
        batched = tf.expandDims(decoded, 0);
        const detections = await faceapi
          .detectAllFaces(batched, new faceapi.TinyFaceDetectorOptions({ scoreThreshold: 0.45, inputSize: 416 }))
          .withFaceLandmarks(true)
          .withFaceDescriptors();
        if (detections.length === 0) throw new FaceApiRuntimeError('NO_FACE');
        if (detections.length !== 1) throw new FaceApiRuntimeError('MULTIPLE_FACES');
        const detection = detections[0];
        const box = detection.detection?.box;
        const score = Number(detection.detection?.score);
        if (!box || !Number.isFinite(score) || score < 0.45
          || ![box.x, box.y, box.width, box.height].every(Number.isFinite)
          || box.width < 80 || box.height < 80) throw new FaceApiRuntimeError('LOW_QUALITY');
        const descriptor = Array.from(detection.descriptor as Float32Array);
        if (!isValidFaceDescriptor(descriptor)) throw new FaceApiRuntimeError('DESCRIPTOR_INVALID');
        return {
          descriptor,
          faceBox: [box.x, box.y, box.width, box.height],
          detectorScore: score,
          qualityScore: Math.max(0, Math.min(1, score)),
        };
      } catch (error) {
        if (error instanceof FaceApiRuntimeError) throw error;
        throw new FaceApiRuntimeError('FACE_API_INFERENCE_FAILED');
      } finally {
        if (batched) batched.dispose();
        if (decoded) decoded.dispose();
      }
    },
  };
}

/** Read JPEG dimensions before decoding to bound decompression work. */
export function jpegDimensions(buffer: Buffer): { width: number; height: number } {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
    throw new FaceApiRuntimeError('JPEG_INVALID');
  }
  const sof = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
  let offset = 2;
  while (offset + 4 <= buffer.length) {
    if (buffer[offset] !== 0xff) throw new FaceApiRuntimeError('JPEG_INVALID');
    while (offset < buffer.length && buffer[offset] === 0xff) offset += 1;
    if (offset >= buffer.length) break;
    const marker = buffer[offset]; offset += 1;
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > buffer.length) break;
    const segmentLength = buffer.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > buffer.length) throw new FaceApiRuntimeError('JPEG_INVALID');
    if (sof.has(marker)) {
      if (segmentLength < 7) throw new FaceApiRuntimeError('JPEG_INVALID');
      const height = buffer.readUInt16BE(offset + 3);
      const width = buffer.readUInt16BE(offset + 5);
      if (width <= 0 || height <= 0) throw new FaceApiRuntimeError('JPEG_INVALID');
      return { width, height };
    }
    offset += segmentLength;
  }
  throw new FaceApiRuntimeError('JPEG_INVALID');
}

let adapterPromise: Promise<FaceApiInferenceAdapter> | null = null;

async function nativeAdapter(): Promise<FaceApiInferenceAdapter> {
  if (!isFaceApiRuntimeCleared()) throw new FaceApiRuntimeError('FACE_API_PROVIDER_NOT_CLEARED');
  if (!adapterPromise) adapterPromise = Promise.resolve().then(createNativeFaceApiAdapter).catch((error) => {
    adapterPromise = null;
    throw error;
  });
  return adapterPromise;
}

export async function isFaceApiRuntimeReady(): Promise<boolean> {
  try {
    await nativeAdapter();
    return true;
  } catch {
    return false;
  }
}

export async function describeFaceApiFrame(jpeg: Buffer): Promise<FaceApiFrameEvidence> {
  return (await nativeAdapter()).describe(jpeg);
}

/** Historical FaceAPI Euclidean matching with explicit ambiguity rejection. */
export function matchFaceApiDescriptor(
  descriptor: number[],
  roster: FaceApiRosterTemplate[],
): FaceApiRosterMatch {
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
