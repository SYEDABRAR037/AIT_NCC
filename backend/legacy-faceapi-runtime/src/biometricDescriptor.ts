export function isValidFaceDescriptor(value: unknown): value is number[] {
  return Array.isArray(value) && value.length === 128
    && value.every((item) => typeof item === 'number' && Number.isFinite(item))
    && Math.hypot(...value) > 1e-8;
}
