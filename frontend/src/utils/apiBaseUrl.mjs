const normalize = (value) => typeof value === 'string' ? value.trim().replace(/\/+$/, '') : '';

const isLocalHost = (hostname = '') => ['localhost', '127.0.0.1', '::1'].includes(hostname);

/** Public/static previews deliberately ignore configured and saved API hosts. */
export function resolveApiBaseUrl({ envUrl, savedBase, windowBase, hostname, previewMode = false }) {
  if (previewMode) return '';

  const configured = normalize(envUrl);
  if (configured) return configured;

  const saved = normalize(savedBase);
  if (saved) return saved;

  const globalBase = normalize(windowBase);
  if (globalBase) return globalBase;
  return '';
}

/** Refuse to turn an unconfigured production request into a same-origin Netlify request. */
export function resolveApiRequestUrl(endpoint, { apiBaseUrl, hostname = 'localhost' }) {
  if (/^https?:\/\//i.test(endpoint)) return endpoint;
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const base = normalize(apiBaseUrl);
  if (!base && !isLocalHost(hostname)) {
    throw new Error('API configuration error: VITE_API_BASE_URL is missing; refusing to send an API request to the frontend origin.');
  }
  return `${base}${cleanEndpoint}`;
}

export async function parseJsonApiResponse(response, endpoint) {
  const contentType = response.headers.get('content-type') || '';
  if (!/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(contentType.trim())) {
    throw new Error(`API response error for ${endpoint}: expected JSON but received ${contentType || 'an unknown content type'} (HTTP ${response.status}).`);
  }
  return response.json();
}
