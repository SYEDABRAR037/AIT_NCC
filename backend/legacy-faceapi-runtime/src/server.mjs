import { createServer } from 'node:http';
import { legacyFaceApiHealth } from './runtime-config.mjs';

const host = process.env.LEGACY_FACEAPI_BIND_HOST || '127.0.0.1';
const port = Number(process.env.LEGACY_FACEAPI_PORT || '8766');

if (host !== '127.0.0.1' || !Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('LEGACY_FACEAPI_BIND_CONFIG_INVALID');
}

if (process.argv.includes('--healthcheck')) {
  const response = await fetch(`http://${host}:${port}/health`, { signal: AbortSignal.timeout(1500) });
  process.exit(response.ok ? 0 : 1);
}

// This isolated package intentionally exposes health only. The primary NCC API
// has no route/client to it, and no inference endpoint is available by default.
const server = createServer((request, response) => {
  if (request.method === 'GET' && request.url === '/health') {
    response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    response.end(JSON.stringify(legacyFaceApiHealth()));
    return;
  }
  response.writeHead(404, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify({ status: 'disabled' }));
});

server.listen(port, host, () => process.stdout.write(`legacy FaceAPI runtime disabled on ${host}:${port}\n`));
