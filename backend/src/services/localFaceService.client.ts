import {
  decryptBiometricPayload,
  isBiometricPayloadCompatible,
  loadBiometricKeyring,
  loadBiometricRuntimeConfig,
  SFACE_DESCRIPTOR_FORMAT,
} from './biometricCrypto.service';
import { FaceApiFaceBox } from './legacyFaceApiMetadata.service';
import { parseRosterFrameDecision, RosterFrameDecision } from './biometricRosterIdentification.service';
import {
  isValidSFaceDescriptor,
  SFACE_MODEL_NAME,
  SFACE_MODEL_VERSION,
  SFACE_PROVIDER_ID,
} from './sfaceRecognition.service';
import { isIP } from 'node:net';
import { loadPrivateFaceTlsFiles, requestPrivateFaceService } from './privateFaceServiceTls.client';
import {
  getBiometricInferenceMode,
  isBiometricInferenceRuntimeEnabled,
  isLocalBiometricVolunteerRuntime,
} from './biometricRuntimePolicy.service';
export { isBiometricInferenceRuntimeEnabled };

export const FACE_SERVICE_CONTRACT_VERSION = 'sface-atomic-v1';

export type OneToOneFrameResult = {
  verdict: 'MATCH' | 'NO_MATCH' | 'NO_FACE' | 'MULTIPLE_FACES' | 'LOW_QUALITY' | 'INVALID_IMAGE' | 'SPOOF_SUSPECTED' | 'MODEL_UNAVAILABLE';
  pad_passed: boolean | null;
  confidence?: number | null;
  liveness_score?: number | null;
  quality_score?: number | null;
};

export type OneToOneVerificationResult = { results: [OneToOneFrameResult, OneToOneFrameResult, OneToOneFrameResult] };
export type PadFrameResult = { live: boolean; score: number; modelVotes: [0 | 1 | 2, 0 | 1 | 2]; qualityScore: number };

const ONE_TO_ONE_VERDICTS = new Set<OneToOneFrameResult['verdict']>([
  'MATCH', 'NO_MATCH', 'NO_FACE', 'MULTIPLE_FACES', 'LOW_QUALITY', 'INVALID_IMAGE', 'SPOOF_SUSPECTED', 'MODEL_UNAVAILABLE',
]);
const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const isBoundedScore = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;

/** Runtime validation for the local service boundary; TS casts alone do not validate network JSON. */
export function parseOneToOneVerificationResult(value: unknown): OneToOneVerificationResult {
  if (!isPlainRecord(value) || Object.keys(value).length !== 1 || !Array.isArray(value.results) || value.results.length !== 3) {
    throw new Error('ONE_TO_ONE_RESPONSE_INVALID');
  }
  const results = value.results.map((row): OneToOneFrameResult => {
    if (!isPlainRecord(row)) throw new Error('ONE_TO_ONE_RESPONSE_INVALID');
    const expectedKeys = ['verdict', 'pad_passed', 'confidence', 'liveness_score', 'quality_score'];
    if (Object.keys(row).length !== expectedKeys.length || expectedKeys.some((key) => !(key in row))) {
      throw new Error('ONE_TO_ONE_RESPONSE_INVALID');
    }
    if (typeof row.verdict !== 'string' || !ONE_TO_ONE_VERDICTS.has(row.verdict as OneToOneFrameResult['verdict'])) {
      throw new Error('ONE_TO_ONE_RESPONSE_INVALID');
    }
    const scoreFields: Array<[string, number, number]> = [
      ['confidence', -1, 1], ['liveness_score', 0, 1], ['quality_score', 0, 1],
    ];
    for (const [field, min, max] of scoreFields) {
      if (row[field] !== null && !isBoundedScore(row[field], min, max)) throw new Error('ONE_TO_ONE_RESPONSE_INVALID');
    }

    if (row.verdict === 'MATCH' || row.verdict === 'NO_MATCH') {
      if (row.pad_passed !== true || !isBoundedScore(row.confidence, -1, 1)
        || !isBoundedScore(row.liveness_score, 0, 1) || !isBoundedScore(row.quality_score, 0, 1)) {
        throw new Error('ONE_TO_ONE_RESPONSE_INVALID');
      }
    } else if (row.verdict === 'SPOOF_SUSPECTED') {
      if (row.pad_passed !== false || !isBoundedScore(row.liveness_score, 0, 1)
        || row.confidence !== null || row.quality_score !== null) throw new Error('ONE_TO_ONE_RESPONSE_INVALID');
    } else if (row.pad_passed !== null || row.confidence !== null || row.liveness_score !== null || row.quality_score !== null) {
      throw new Error('ONE_TO_ONE_RESPONSE_INVALID');
    }

    return row as OneToOneFrameResult;
  });
  return { results: results as OneToOneVerificationResult['results'] };
}

export function isLocalBiometricVolunteerEnabled(): boolean {
  return isLocalBiometricVolunteerRuntime();
}

/**
 * Reports readiness only for the isolated local volunteer runtime. This is a
 * loopback health probe, not a biometric operation; it never sends frames or
 * templates and hosted runtimes fail closed before making a request.
 */
export async function isLocalFaceServiceReady(): Promise<boolean> {
  // The historical FaceAPI runtime is isolated under legacy-faceapi-runtime.
  // The primary NCC backend never loads it or reports it ready.
  return false;
}

/**
 * Readiness for the restored YuNet/SFace + dual-MiniFASNet provider. The
 * backend and face-service clearance flags are independently required and the
 * loopback/database runtime gate is checked before any health request.
 */
export async function isLocalSFaceServiceReady(): Promise<boolean> {
  if (!isBiometricInferenceRuntimeEnabled()
    || process.env.FACE_MODEL_ARTIFACTS_CLEARED?.trim().toLowerCase() !== 'true'
    || process.env.PAD_MODEL_ARTIFACTS_CLEARED?.trim().toLowerCase() !== 'true') return false;
  try {
    const config = faceServiceConfig();
    const readinessPath = config.mode === 'PRIVATE_HOSTED' ? '/internal/ready' : '/health';
    const response = await faceServiceFetch(config, `${config.baseUrl}${readinessPath}`, {
      method: 'GET', redirect: 'error',
      headers: serviceHeaders(config),
      signal: AbortSignal.timeout(2_000),
    }, 2_000);
    assertPrivateServiceIdentity(response, config);
    if (!response.ok) return false;
    const value: unknown = await response.json().catch(() => null);
    return isPlainRecord(value)
      && Object.keys(value).length === 8
      && value.status === (config.mode === 'PRIVATE_HOSTED' ? 'ready-private-hosted' : 'ready-local-only')
      && value.biometrics_enabled === true
      && value.model_artifacts_cleared === true
      && value.model_ready === true
      && value.provider_id === SFACE_PROVIDER_ID
      && value.model_name === SFACE_MODEL_NAME
      && value.model_version === SFACE_MODEL_VERSION
      && value.descriptor_format === SFACE_DESCRIPTOR_FORMAT;
  } catch {
    return false;
  }
}

type FaceServiceConfig = {
  mode: 'LOCAL_LOOPBACK' | 'PRIVATE_HOSTED';
  baseUrl: string;
  secret: string;
  clientId: string;
  expectedServiceId: string;
};

/** Parse a strict service destination. PRIVATE_HOSTED is explicit and can never fall back to loopback. */
export function resolveFaceServiceConfig(env: Record<string, string | undefined> = process.env): FaceServiceConfig {
  const mode = getBiometricInferenceMode(env);
  if (!mode) throw new Error('BIOMETRIC_PROVIDER_NOT_CLEARED');
  const secret = env.FACE_SERVICE_SECRET || '';
  if (secret.length < 32) throw new Error('FACE_SERVICE_CONFIG_INVALID');

  if (mode === 'LOCAL_LOOPBACK') {
    if (!isLocalBiometricVolunteerRuntime(env)) throw new Error('BIOMETRIC_PROVIDER_NOT_CLEARED');
    const baseUrl = (env.FACE_SERVICE_URL || 'http://127.0.0.1:8765').replace(/\/$/, '');
    if (!/^http:\/\/127\.0\.0\.1(?::\d+)?$/.test(baseUrl)) throw new Error('LOCAL_FACE_SERVICE_CONFIG_INVALID');
    return {
      mode,
      baseUrl,
      secret,
      clientId: env.FACE_SERVICE_CLIENT_ID || 'ncc-backend-local',
      expectedServiceId: env.FACE_SERVICE_EXPECTED_ID || 'ncc-face-service-local',
    };
  }

  const rawUrl = env.FACE_SERVICE_URL || '';
  const approvedHosts = (env.FACE_SERVICE_PRIVATE_HOSTS || '').split(',').map((host) => host.trim().toLowerCase()).filter(Boolean);
  const approvedPort = Number(env.FACE_SERVICE_PRIVATE_PORT || '');
  const clientId = env.FACE_SERVICE_CLIENT_ID || '';
  const expectedServiceId = env.FACE_SERVICE_EXPECTED_ID || '';
  try {
    const url = new URL(rawUrl);
    const hostname = url.hostname.toLowerCase();
    const validId = (value: string) => /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}$/.test(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash
      || !Number.isInteger(approvedPort) || approvedPort < 1 || approvedPort > 65535
      || [18012, 18013, 19099].includes(approvedPort) || url.port === '' || Number(url.port) !== approvedPort
      || isIP(hostname) !== 0 || hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')
      || hostname === 'onrender.com' || hostname.endsWith('.onrender.com')
      || !approvedHosts.includes(hostname) || !validId(clientId) || !validId(expectedServiceId)
      || env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
      throw new Error('PRIVATE_FACE_SERVICE_CONFIG_INVALID');
    }
    // Fail closed before network access if trust/client identity material is
    // absent, unreadable, malformed, or has permissive private-key mode bits.
    loadPrivateFaceTlsFiles(env);
    return { mode, baseUrl: url.origin, secret, clientId, expectedServiceId };
  } catch {
    throw new Error('PRIVATE_FACE_SERVICE_CONFIG_INVALID');
  }
}

function faceServiceConfig(localOnly = false, nonBiometricHealthOnly = false): FaceServiceConfig {
  const config = resolveFaceServiceConfig();
  if (localOnly && config.mode !== 'LOCAL_LOOPBACK') throw new Error('LOCAL_FACE_SERVICE_CONFIG_INVALID');
  if (!nonBiometricHealthOnly && !isBiometricInferenceRuntimeEnabled()) {
    throw new Error('BIOMETRIC_PROVIDER_NOT_CLEARED');
  }
  return config;
}

function serviceHeaders(config: FaceServiceConfig, contentType?: string): Record<string, string> {
  return {
    ...(contentType ? { 'content-type': contentType } : {}),
    'x-service-secret': config.secret,
    'x-service-client-id': config.clientId,
  };
}

async function faceServiceFetch(
  config: FaceServiceConfig,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  if (config.mode === 'PRIVATE_HOSTED') {
    return requestPrivateFaceService(url, init, timeoutMs);
  }
  // Keep LOCAL_LOOPBACK's existing plain-HTTP behavior unchanged.
  return fetch(url, init);
}

function assertPrivateServiceIdentity(response: Response, config: FaceServiceConfig): void {
  if (config.mode === 'PRIVATE_HOSTED'
    && response.headers.get('x-face-service-id') !== config.expectedServiceId) {
    throw new Error('FACE_SERVICE_IDENTITY_INVALID');
  }
}

/** Authenticated non-biometric connectivity check; it never calls model readiness or sends frames/templates. */
export async function isFaceServiceIdentityReady(): Promise<boolean> {
  try {
    const config = faceServiceConfig(false, true);
    const response = await faceServiceFetch(config, `${config.baseUrl}/internal/health`, {
      method: 'GET', redirect: 'error', headers: serviceHeaders(config), signal: AbortSignal.timeout(2_000),
    }, 2_000);
    assertPrivateServiceIdentity(response, config);
    if (!response.ok) return false;
    const value: unknown = await response.json().catch(() => null);
    return isPlainRecord(value)
      && Object.keys(value).length === 3
      && value.status === 'available'
      && value.contract_version === FACE_SERVICE_CONTRACT_VERSION
      && value.service_id === config.expectedServiceId;
  } catch {
    return false;
  }
}

export async function postFrame(path: string, frame: Buffer): Promise<any> {
  const config = faceServiceConfig();
  const response = await faceServiceFetch(config, `${config.baseUrl}${path}`, {
    method: 'POST', redirect: 'error',
    headers: serviceHeaders(config, 'image/jpeg'),
    body: new Uint8Array(frame),
    signal: AbortSignal.timeout(12_000),
  }, 12_000);
  assertPrivateServiceIdentity(response, config);
  const result: any = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(result?.detail?.code || 'FACE_SERVICE_UNAVAILABLE'), { status: response.status });
  return result;
}

export type SFaceEnrollmentFrameResult = {
  descriptor: number[];
  qualityScore: number;
  livenessScore: number;
};

export function parseSFaceEnrollmentFrameResult(value: unknown): SFaceEnrollmentFrameResult {
  const expected = ['verdict', 'provider_id', 'model_name', 'model_version', 'descriptor_format', 'embedding', 'quality_score', 'liveness_score'];
  if (!isPlainRecord(value) || Object.keys(value).length !== expected.length
    || expected.some((key) => !(key in value))
    || value.provider_id !== SFACE_PROVIDER_ID
    || value.model_name !== SFACE_MODEL_NAME
    || value.model_version !== SFACE_MODEL_VERSION
    || value.descriptor_format !== SFACE_DESCRIPTOR_FORMAT
    || !isBoundedScore(value.liveness_score, 0, 1)) {
    throw new Error('SFACE_ENROLLMENT_RESPONSE_INVALID');
  }
  if (value.verdict === 'LIVENESS_FAILED' && value.embedding === null && value.quality_score === null) {
    throw new Error('SPOOF_SUSPECTED');
  }
  if (value.verdict !== 'MATCH' || !isValidSFaceDescriptor(value.embedding)
    || !isBoundedScore(value.quality_score, 0, 1)) throw new Error('SFACE_ENROLLMENT_RESPONSE_INVALID');
  return {
    descriptor: value.embedding,
    qualityScore: value.quality_score,
    livenessScore: value.liveness_score,
  };
}

/** Analyze a single JPEG with server-side YuNet, SFace and both PAD models. */
export async function analyzeSFaceEnrollmentFrame(frame: Buffer): Promise<SFaceEnrollmentFrameResult> {
  if (!Buffer.isBuffer(frame) || frame.length === 0 || frame.length > 2 * 1024 * 1024) {
    throw new Error('SFACE_FRAME_INPUT_INVALID');
  }
  return parseSFaceEnrollmentFrameResult(await postFrame('/enroll/analyze', frame));
}

export type SFaceRosterFrameInput = { cadetId: string; embedding: number[] };
export type SFaceRosterScanResult = { results: [RosterFrameDecision, RosterFrameDecision, RosterFrameDecision] };
export const MAX_SFACE_ROSTER_SIZE = 1000;
export const MAX_SFACE_FRAME_BYTES = 2 * 1024 * 1024;
export const MAX_SFACE_SCAN_BODY_BYTES = 16 * 1024 * 1024;

export function parseSFaceRosterScanResponse(value: unknown): SFaceRosterScanResult {
  if (!isPlainRecord(value) || Object.keys(value).length !== 1 || !Array.isArray(value.results) || value.results.length !== 3) {
    throw new Error('SFACE_ROSTER_RESPONSE_INVALID');
  }
  const results = value.results.map((row) => parseRosterFrameDecision(row));
  return { results: results as SFaceRosterScanResult['results'] };
}

/** One authenticated request carries only the server-derived SFace gallery and three fresh JPEGs. */
export async function identifySFaceRosterFrames(
  templates: SFaceRosterFrameInput[],
  frames: Buffer[],
): Promise<SFaceRosterScanResult> {
  if (!Array.isArray(templates) || templates.length < 1 || templates.length > MAX_SFACE_ROSTER_SIZE
    || new Set(templates.map((row) => row.cadetId)).size !== templates.length
    || templates.some((row) => !row.cadetId || !isValidSFaceDescriptor(row.embedding))
    || !Array.isArray(frames) || frames.length !== 3
    || frames.some((frame) => !Buffer.isBuffer(frame) || frame.length === 0 || frame.length > MAX_SFACE_FRAME_BYTES)) {
    throw new Error('SFACE_ROSTER_SCAN_INPUT_INVALID');
  }

  const config = faceServiceConfig();
  const requestBody = Buffer.from(JSON.stringify({
    gallery: templates.map((row) => ({ cadet_id: row.cadetId, embedding: row.embedding })),
    frames: frames.map((frame) => frame.toString('base64')),
  }), 'utf8');
  try {
    if (requestBody.length > MAX_SFACE_SCAN_BODY_BYTES) throw new Error('SFACE_ROSTER_SCAN_BODY_TOO_LARGE');
    const response = await faceServiceFetch(config, `${config.baseUrl}/identify-roster`, {
      method: 'POST', redirect: 'error',
      headers: serviceHeaders(config, 'application/json'),
      body: requestBody,
      signal: AbortSignal.timeout(12_000),
    }, 12_000);
    assertPrivateServiceIdentity(response, config);
    const result: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const code = isPlainRecord(result) && isPlainRecord(result.detail) && typeof result.detail.code === 'string'
        ? result.detail.code : 'FACE_SERVICE_UNAVAILABLE';
      throw Object.assign(new Error(code), { status: response.status });
    }
    return parseSFaceRosterScanResponse(result);
  } finally {
    requestBody.fill(0);
  }
}

/** Sends the original JPEG plus the server-derived FaceAPI box to MiniFASNet PAD only. */
export async function analyzePresentationAttack(frame: Buffer, faceBox: FaceApiFaceBox): Promise<PadFrameResult> {
  if (!Buffer.isBuffer(frame) || frame.length === 0 || frame.length > 2 * 1024 * 1024
    || faceBox.length !== 4 || faceBox.some((value) => !Number.isFinite(value))) {
    throw new Error('PAD_INPUT_INVALID');
  }
  const config = faceServiceConfig(true);
  const response = await faceServiceFetch(config, `${config.baseUrl}/pad/analyze`, {
    method: 'POST', redirect: 'error',
    headers: {
      'content-type': 'image/jpeg',
      ...serviceHeaders(config, 'image/jpeg'),
      'x-face-box': faceBox.join(','),
    },
    body: new Uint8Array(frame),
    signal: AbortSignal.timeout(12_000),
  }, 12_000);
  assertPrivateServiceIdentity(response, config);
  const value: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const code = isPlainRecord(value) && isPlainRecord(value.detail) && typeof value.detail.code === 'string'
      ? value.detail.code : 'PAD_SERVICE_UNAVAILABLE';
    throw Object.assign(new Error(code), { status: response.status });
  }
  if (!isPlainRecord(value) || Object.keys(value).length !== 4
    || typeof value.live !== 'boolean'
    || !isBoundedScore(value.score, 0, 1)
    || !isBoundedScore(value.quality_score, 0, 1)
    || !Array.isArray(value.model_votes) || value.model_votes.length !== 2
    || value.model_votes.some((vote) => ![0, 1, 2].includes(vote as number))) {
    throw new Error('PAD_RESPONSE_INVALID');
  }
  return {
    live: value.live,
    score: value.score,
    qualityScore: value.quality_score,
    modelVotes: value.model_votes as PadFrameResult['modelVotes'],
  };
}

/** Sends exactly one server-decrypted selected template and three frames; no gallery is touched. */
export async function verifyOneToOne(
  cadetId: string,
  encryptedDescriptor: string,
  frames: Buffer[],
): Promise<OneToOneVerificationResult> {
  if (!cadetId || !encryptedDescriptor || frames.length !== 3 || frames.some((frame) => !Buffer.isBuffer(frame) || frame.length === 0 || frame.length > 2 * 1024 * 1024)) {
    throw new Error('ONE_TO_ONE_INPUT_INVALID');
  }
  const config = faceServiceConfig(true);
  const runtimeConfig = loadBiometricRuntimeConfig();
  const payload = (() => {
    try {
      return decryptBiometricPayload(encryptedDescriptor, cadetId, runtimeConfig.keyring);
    } catch {
      throw new Error('ONE_TO_ONE_TEMPLATE_INELIGIBLE');
    }
  })();
  if (payload.descriptorFormat !== SFACE_DESCRIPTOR_FORMAT
    || !isBiometricPayloadCompatible(payload, runtimeConfig)
    || payload.descriptor.length !== 128
    || payload.descriptor.some((value) => !Number.isFinite(value))) throw new Error('ONE_TO_ONE_TEMPLATE_INELIGIBLE');
  const template = payload.descriptor;
  const response = await faceServiceFetch(config, `${config.baseUrl}/verify-1-to-1`, {
    method: 'POST', redirect: 'error',
    headers: serviceHeaders(config, 'application/json'),
    body: JSON.stringify({ template, frames: frames.map((frame) => frame.toString('base64')) }),
    signal: AbortSignal.timeout(12_000),
  }, 12_000);
  assertPrivateServiceIdentity(response, config);
  const result: unknown = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detailCode = isPlainRecord(result) && isPlainRecord(result.detail) && typeof result.detail.code === 'string'
      ? result.detail.code : 'FACE_SERVICE_UNAVAILABLE';
    throw Object.assign(new Error(detailCode), { status: response.status });
  }
  return parseOneToOneVerificationResult(result);
}
