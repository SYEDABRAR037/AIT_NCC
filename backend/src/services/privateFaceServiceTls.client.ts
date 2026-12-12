import { readFileSync, statSync } from 'node:fs';
import { request as httpsRequest, Agent, RequestOptions } from 'node:https';
import { isAbsolute } from 'node:path';

export type PrivateFaceTlsFiles = {
  ca: Buffer;
  cert: Buffer;
  key: Buffer;
};

const TLS_FILES = {
  ca: 'FACE_SERVICE_SERVER_CA_FILE',
  cert: 'FACE_SERVICE_CLIENT_CERT_FILE',
  key: 'FACE_SERVICE_CLIENT_KEY_FILE',
} as const;

/** Load only explicit certificate files. No system/public CA fallback is used. */
export function loadPrivateFaceTlsFiles(env: Record<string, string | undefined> = process.env): PrivateFaceTlsFiles {
  const read = (name: string, pemLabel: RegExp, privateKey = false): Buffer => {
    const file = env[name]?.trim() || '';
    if (!isAbsolute(file)) throw new Error('PRIVATE_FACE_TLS_CONFIG_INVALID');
    let stat;
    let data: Buffer;
    try {
      stat = statSync(file);
      if (!stat.isFile()) throw new Error('invalid');
      if (privateKey && (stat.mode & 0o077) !== 0) throw new Error('permissions');
      data = readFileSync(file);
    } catch {
      throw new Error('PRIVATE_FACE_TLS_CONFIG_INVALID');
    }
    if (!pemLabel.test(data.toString('ascii'))) throw new Error('PRIVATE_FACE_TLS_CONFIG_INVALID');
    return data;
  };

  return {
    ca: read(TLS_FILES.ca, /-----BEGIN CERTIFICATE-----/),
    cert: read(TLS_FILES.cert, /-----BEGIN CERTIFICATE-----/),
    key: read(TLS_FILES.key, /-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/, true),
  };
}

/**
 * A dedicated Node HTTPS request path for private-hosted calls. Explicit `ca`
 * intentionally replaces Node's built-in CA set; certificate and SAN checks
 * remain enabled. No redirects are followed.
 */
export async function requestPrivateFaceService(
  urlValue: string,
  init: { method?: string; headers?: unknown; body?: unknown },
  timeoutMs: number,
  tlsFiles = loadPrivateFaceTlsFiles(),
): Promise<Response> {
  const url = new URL(urlValue);
  if (url.protocol !== 'https:' || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) {
    throw new Error('PRIVATE_FACE_TLS_REQUEST_INVALID');
  }
  const agent = new Agent({
    ca: tlsFiles.ca,
    cert: tlsFiles.cert,
    key: tlsFiles.key,
    minVersion: 'TLSv1.2',
    rejectUnauthorized: true,
    keepAlive: false,
  });
  const headers: Record<string, string> = {};
  if (init.headers instanceof Headers) {
    init.headers.forEach((value, name) => { headers[name] = value; });
  } else if (Array.isArray(init.headers)) {
    for (const [name, value] of init.headers) headers[String(name)] = String(value);
  } else if (init.headers && typeof init.headers === 'object') {
    for (const [name, value] of Object.entries(init.headers)) headers[name] = String(value);
  }
  const body = init.body;

  try {
    return await new Promise<Response>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (callback: () => void) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        agent.destroy();
        callback();
      };
      const options: RequestOptions = {
        method: init.method || 'GET',
        headers,
        agent,
        minVersion: 'TLSv1.2',
        rejectUnauthorized: true,
      };
      const request = httpsRequest(url, options, (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 128 * 1024) {
            request.destroy(new Error('PRIVATE_FACE_RESPONSE_TOO_LARGE'));
            return;
          }
          chunks.push(Buffer.from(chunk));
        });
        response.on('error', (error) => finish(() => reject(error)));
        response.on('end', () => {
          const status = response.statusCode || 502;
          const responseHeaders = new Headers();
          for (const [name, value] of Object.entries(response.headers)) {
            if (typeof value === 'string') responseHeaders.set(name, value);
            else if (Array.isArray(value)) responseHeaders.set(name, value.join(', '));
          }
          finish(() => resolve(new Response(Buffer.concat(chunks), {
            status: status >= 200 && status <= 599 ? status : 502,
            headers: responseHeaders,
          })));
        });
      });
      request.on('error', (error) => finish(() => reject(error)));
      timer = setTimeout(() => request.destroy(new Error('PRIVATE_FACE_REQUEST_TIMEOUT')), timeoutMs);
      if (typeof body === 'string' || body instanceof Uint8Array) request.write(body);
      else if (body !== undefined && body !== null) {
        request.destroy(new Error('PRIVATE_FACE_REQUEST_BODY_INVALID'));
        return;
      }
      request.end();
    });
  } catch (error) {
    agent.destroy();
    throw error;
  }
}
