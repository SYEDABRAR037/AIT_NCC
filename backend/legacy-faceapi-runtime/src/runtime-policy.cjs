const HOSTED_MARKERS = [
  'RENDER', 'RENDER_SERVICE_ID', 'VERCEL', 'VERCEL_ENV', 'NETLIFY', 'CONTEXT',
  'AWS_EXECUTION_ENV', 'AWS_LAMBDA_FUNCTION_NAME', 'K_SERVICE', 'GAE_ENV', 'DYNO',
  'WEBSITE_INSTANCE_ID', 'FLY_APP_NAME', 'RAILWAY_ENVIRONMENT',
];

function isLegacyFaceApiRuntimeEnabled(env = process.env) {
  return env.LEGACY_FACEAPI_RUNTIME_ENABLED === 'true'
    && env.NODE_ENV === 'development'
    && env.BIOMETRICS_ENABLED === 'true'
    && env.FACE_API_MODEL_ARTIFACTS_CLEARED === 'true'
    && !HOSTED_MARKERS.some((name) => Boolean(env[name]))
    && env.LEGACY_FACEAPI_BIND_HOST === '127.0.0.1';
}

module.exports = { isLegacyFaceApiRuntimeEnabled };
