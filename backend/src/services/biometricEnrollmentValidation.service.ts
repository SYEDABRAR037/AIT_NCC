import { createHash } from 'crypto';

export type EnrollmentFrameInput = { buffer: Buffer; mimetype: string; size: number };
export type EnrollmentFrameValidation = { valid: true } | { valid: false; code: string; status: number };

const MAX_FRAME_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_BYTES = 10 * 1024 * 1024;

/** Structural validation only; full JPEG decode, face quality and PAD run server-side in their approved providers. */
export function validateFiveJpegEnrollmentFrames(frames: EnrollmentFrameInput[]): EnrollmentFrameValidation {
  if (!Array.isArray(frames) || frames.length !== 5) return { valid: false, code: 'FIVE_JPEG_SAMPLES_REQUIRED', status: 400 };
  let total = 0;
  for (const frame of frames) {
    if (!Buffer.isBuffer(frame?.buffer) || frame.buffer.length < 4 || frame.size !== frame.buffer.length
      || frame.mimetype !== 'image/jpeg' || frame.buffer.length > MAX_FRAME_BYTES
      || frame.buffer[0] !== 0xff || frame.buffer[1] !== 0xd8) {
      return { valid: false, code: 'FIVE_JPEG_SAMPLES_REQUIRED', status: 400 };
    }
    total += frame.buffer.length;
  }
  if (total > MAX_TOTAL_BYTES) return { valid: false, code: 'ENROLLMENT_PAYLOAD_TOO_LARGE', status: 413 };
  const unique = new Set(frames.map(({ buffer }) => createHash('sha256').update(buffer).digest('hex')));
  if (unique.size !== frames.length) return { valid: false, code: 'DUPLICATE_ENROLLMENT_FRAME', status: 422 };
  return { valid: true };
}
