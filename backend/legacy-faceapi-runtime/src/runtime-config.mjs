import policy from './runtime-policy.cjs';
const { isLegacyFaceApiRuntimeEnabled } = policy;

export { isLegacyFaceApiRuntimeEnabled };

export function legacyFaceApiHealth(env = process.env) {
  return {
    status: isLegacyFaceApiRuntimeEnabled(env) ? 'configured-disabled' : 'disabled',
    provider_id: 'local-faceapi-minifasnet',
    model_loaded: false,
    inference_available: false,
  };
}
