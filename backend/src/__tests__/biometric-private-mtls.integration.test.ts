import './test-isolation-guard';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest, Agent } from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { requestPrivateFaceService } from '../services/privateFaceServiceTls.client';

const backendRoot = resolve(__dirname, '../..');
const repositoryRoot = resolve(backendRoot, '..');
const faceServiceRoot = join(repositoryRoot, 'face-service');
const python = process.env.FACE_SERVICE_TEST_PYTHON || join(faceServiceRoot, '.venv', 'bin', 'python');
const secret = 'synthetic-private-service-secret-0123456789';
const clientId = 'ncc-backend-tls-test';
const serviceId = 'ncc-face-tls-test';

function openssl(args: string[], cwd: string): void {
  const result = spawnSync('openssl', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`OpenSSL test fixture generation failed: ${result.stderr.slice(0, 300)}`);
}

function createCa(dir: string, name: string): { cert: string; key: string; config: string } {
  const key = join(dir, `${name}.key`);
  const cert = join(dir, `${name}.crt`);
  const csr = join(dir, `${name}.csr`);
  openssl(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30', '-keyout', key, '-out', cert,
    '-subj', `/CN=${name}`, '-addext', 'basicConstraints=critical,CA:TRUE',
    '-addext', 'keyUsage=critical,keyCertSign,cRLSign'], dir);
  chmodSync(key, 0o600);
  const caDir = join(dir, `${name}-db`);
  mkdirSync(join(caDir, 'newcerts'), { recursive: true });
  writeFileSync(join(caDir, 'index.txt'), '');
  writeFileSync(join(caDir, 'serial'), '1000\n');
  const config = join(caDir, 'openssl.cnf');
  writeFileSync(config, `[ ca ]\ndefault_ca = CA_default\n[ CA_default ]\ndir = ${caDir}\ndatabase = $dir/index.txt\nnew_certs_dir = $dir/newcerts\ncertificate = ${cert}\nprivate_key = ${key}\nserial = $dir/serial\ndefault_md = sha256\npolicy = policy_any\n[ policy_any ]\ncommonName = supplied\n`);
  return { cert, key, config };
}

function issueCertificate(
  dir: string,
  ca: { cert: string; key: string; config: string },
  name: string,
  san: string,
  usage: 'serverAuth' | 'clientAuth',
  expired = false,
): { cert: string; key: string } {
  const key = join(dir, `${name}.key`);
  const csr = join(dir, `${name}.csr`);
  const cert = join(dir, `${name}.crt`);
  const ext = join(dir, `${name}.ext`);
  openssl(['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', csr, '-subj', `/CN=${name}`], dir);
  chmodSync(key, 0o600);
  writeFileSync(ext, `basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=${usage}\nsubjectAltName=${san}\n`);
  if (expired) {
    openssl(['ca', '-batch', '-config', ca.config, '-in', csr, '-out', cert,
      '-startdate', '20200101000000Z', '-enddate', '20200102000000Z', '-extfile', ext], dir);
  } else {
    openssl(['x509', '-req', '-in', csr, '-CA', ca.cert, '-CAkey', ca.key, '-set_serial', String(Math.floor(Math.random() * 1e9) + 1),
      '-days', '7', '-extfile', ext, '-out', cert], dir);
  }
  return { cert, key };
}

async function unusedPort(): Promise<number> {
  const { createServer } = await import('node:net');
  const server = createServer();
  await new Promise<void>((resolvePromise, reject) => server.once('error', reject).listen(0, '127.0.0.1', () => resolvePromise()));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolvePromise, reject) => server.close((error) => error ? reject(error) : resolvePromise()));
  return port;
}

function certificateFingerprint(certificate: { cert: string }): string {
  return new X509Certificate(readFileSync(certificate.cert)).fingerprint256.replace(/:/g, '').toLowerCase();
}

function startPrivateService(
  port: number,
  server: { cert: string; key: string },
  clientCa: string,
  currentClient: { cert: string },
  nextClient?: { cert: string },
  overlapUntil?: string,
) {
  const env = {
    ...process.env,
    NODE_ENV: 'production', RENDER: 'true', RENDER_SERVICE_ID: 'face-synthetic-private',
    FACE_SERVICE_MODE: 'private-hosted', FACE_SERVICE_TLS_ACTIVE: '',
    FACE_SERVICE_DEPLOYMENT_ENV: 'staging',
    FACE_SERVICE_CLIENT_CERT_SHA256: certificateFingerprint(currentClient),
    FACE_SERVICE_CLIENT_CERT_NEXT_SHA256: nextClient ? certificateFingerprint(nextClient) : '',
    FACE_SERVICE_CLIENT_CERT_ROTATION_OVERLAP_UNTIL: overlapUntil || '',
    FACE_SERVICE_ID: serviceId, FACE_SERVICE_EXPECTED_CLIENT_ID: clientId, FACE_SERVICE_SECRET: secret,
    BIOMETRICS_ENABLED: 'false', FACE_MODEL_ARTIFACTS_CLEARED: 'false', PAD_MODEL_ARTIFACTS_CLEARED: 'false',
    FACE_SERVICE_TLS_CERT_FILE: server.cert, FACE_SERVICE_TLS_KEY_FILE: server.key, FACE_SERVICE_CLIENT_CA_FILE: clientCa,
  };
  const script = `from app.private_server import run_private_tls; run_private_tls(host="127.0.0.1", port=${port})`;
  const child = spawn(python, ['-c', script], { cwd: faceServiceRoot, env, stdio: 'ignore' });
  return child;
}

async function stop(child: ReturnType<typeof spawn> | undefined): Promise<void> {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([new Promise<void>((resolvePromise) => child.once('exit', () => resolvePromise())), delay(2_000)]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

async function waitForServer(child: ReturnType<typeof spawn>, port: number): Promise<void> {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Private TLS service exited during startup (${child.exitCode})`);
    try {
      const net = await import('node:net');
      await new Promise<void>((resolvePromise, reject) => {
        const socket = net.createConnection({ host: '127.0.0.1', port });
        socket.once('connect', () => { socket.destroy(); resolvePromise(); });
        socket.once('error', reject);
      });
      return;
    } catch { await delay(100); }
  }
  throw new Error('Private TLS service did not start');
}

async function rawHttps(url: string, ca: Buffer, cert?: Buffer, key?: Buffer, maxVersion?: 'TLSv1.1'): Promise<void> {
  const agent = new Agent({ ca, ...(cert && key ? { cert, key } : {}),
    minVersion: maxVersion ? 'TLSv1' : 'TLSv1.2', ...(maxVersion ? { maxVersion } : {}), rejectUnauthorized: true });
  try {
    await new Promise<void>((resolvePromise, reject) => {
      const request = httpsRequest(url, { agent, method: 'GET' }, (response) => {
        response.resume();
        response.once('end', resolvePromise);
      });
      request.once('error', reject);
      request.end();
    });
  } finally { agent.destroy(); }
}

async function run(): Promise<void> {
  assert.ok(existsSync(python), `Python test interpreter not found: ${python}`);
  const directory = mkdtempSync(join(tmpdir(), 'ncc-private-mtls-'));
  const serverCa = createCa(directory, 'server-ca');
  const clientCa = createCa(directory, 'backend-client-ca');
  const otherCa = createCa(directory, 'other-ca');
  const validServer = issueCertificate(directory, serverCa, 'server-valid', 'DNS:localhost', 'serverAuth');
  const wrongSanServer = issueCertificate(directory, serverCa, 'server-wrong-san', 'DNS:wrong.example', 'serverAuth');
  const expiredServer = issueCertificate(directory, serverCa, 'server-expired', 'DNS:localhost', 'serverAuth', true);
  const validClient = issueCertificate(directory, clientCa, 'backend-client', 'URI:spiffe://ait-ncc/backend/staging', 'clientAuth');
  const wrongIdentityClient = issueCertificate(directory, clientCa, 'backend-client-wrong-identity', 'URI:spiffe://ait-ncc/backend/production', 'clientAuth');
  const retiredClient = issueCertificate(directory, clientCa, 'backend-client-retired', 'URI:spiffe://ait-ncc/backend/staging', 'clientAuth');
  const nextClient = issueCertificate(directory, clientCa, 'backend-client-next', 'URI:spiffe://ait-ncc/backend/staging', 'clientAuth');
  const rotatedClient = issueCertificate(directory, otherCa, 'backend-client-rotated', 'URI:urn:ncc:backend:tls-test', 'clientAuth');
  const expiredClient = issueCertificate(directory, clientCa, 'backend-client-expired', 'URI:urn:ncc:backend:tls-test', 'clientAuth', true);

  const makeFiles = (serverTrust = serverCa.cert, client = validClient) => ({
    ca: readFileSync(serverTrust), cert: readFileSync(client.cert), key: readFileSync(client.key),
  });
  const headers = { 'x-service-secret': secret, 'x-service-client-id': clientId };
  let active: ReturnType<typeof spawn> | undefined;
  let port = await unusedPort();
  const start = async (
    server = validServer,
    currentClient = validClient,
    nextClient?: { cert: string },
    overlapUntil?: string,
  ) => {
    await stop(active);
    port = await unusedPort();
    active = startPrivateService(port, server, clientCa.cert, currentClient, nextClient, overlapUntil);
    await waitForServer(active, port);
  };
  const call = async (tlsFiles = makeFiles(), requestHeaders: Record<string, string> = headers, timeout = 2_000) =>
    requestPrivateFaceService(`https://localhost:${port}/internal/health`, { method: 'GET', headers: requestHeaders }, timeout, tlsFiles);

  try {
    await start();
    const healthy = await call();
    assert.equal(healthy.status, 200, 'valid mTLS and service auth allow internal health');
    assert.equal(healthy.headers.get('x-face-service-id'), serviceId);
    assert.deepEqual(await healthy.json(), { status: 'available', contract_version: 'sface-atomic-v1', service_id: serviceId });
    assert.equal(process.env.BIOMETRICS_ENABLED, undefined, 'test did not enable host biometric processing');

    await assert.rejects(rawHttps(`https://localhost:${port}/internal/health`, readFileSync(serverCa.cert)),
      'client without certificate must fail TLS handshake');
    await assert.rejects(rawHttps(`https://localhost:${port}/internal/health`, readFileSync(serverCa.cert),
      readFileSync(validClient.cert), readFileSync(validClient.key), 'TLSv1.1'),
    'TLS 1.1 must not negotiate with the TLS 1.2+ service');
    await assert.rejects(call(makeFiles(serverCa.cert, rotatedClient)), 'client certificate from an untrusted/rotated CA must fail');
    await assert.rejects(call(makeFiles(serverCa.cert, retiredClient)), 'trusted but retired leaf fingerprint must fail');
    await assert.rejects(requestPrivateFaceService(`https://localhost:${port}/internal/health`, { method: 'GET', headers }, 2_000,
      { ca: readFileSync(serverCa.cert), cert: readFileSync(validClient.cert), key: readFileSync(nextClient.key) }),
    'client certificate/private-key mismatch must fail TLS authentication');
    const wrongSecret = await call(makeFiles(), { ...headers, 'x-service-secret': 'wrong' });
    assert.equal(wrongSecret.status, 401);
    const wrongIdentity = await call(makeFiles(), { ...headers, 'x-service-client-id': 'another-backend' });
    assert.equal(wrongIdentity.status, 401);
    await assert.rejects(call(makeFiles(otherCa.cert)), 'untrusted server CA must fail');
    await assert.rejects(call(makeFiles(serverCa.cert, expiredClient)), 'expired client certificate must fail');

    const overlapUntil = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    await stop(active);
    port = await unusedPort();
    active = startPrivateService(port, validServer, clientCa.cert, validClient, nextClient, overlapUntil);
    await waitForServer(active, port);
    assert.equal((await call(makeFiles(serverCa.cert, validClient))).status, 200, 'current identity works during bounded overlap');
    assert.equal((await call(makeFiles(serverCa.cert, nextClient))).status, 200, 'next identity works during bounded overlap');

    await stop(active);
    port = await unusedPort();
    active = startPrivateService(port, validServer, clientCa.cert, validClient, nextClient, new Date(Date.now() - 1000).toISOString());
    await waitForServer(active, port);
    await assert.rejects(call(makeFiles(serverCa.cert, validClient)), 'retired current identity fails after overlap deadline');
    assert.equal((await call(makeFiles(serverCa.cert, nextClient))).status, 200, 'next identity remains valid after overlap deadline');

    await start(validServer, wrongIdentityClient);
    await assert.rejects(call(makeFiles(serverCa.cert, wrongIdentityClient), {
      ...headers,
      'x-forwarded-client-cert': 'URI=spiffe://ait-ncc/backend/staging',
      'x-client-certificate-identity': 'spiffe://ait-ncc/backend/staging',
    }), 'trusted certificate with the wrong identity must fail even with spoofed proxy headers');
    await start(wrongSanServer);
    await assert.rejects(call(), /altname|hostname|certificate/i, 'wrong server SAN must fail hostname verification');
    await start(expiredServer);
    await assert.rejects(call(), /expired|certificate|not yet valid/i, 'expired server certificate must fail');

    const httpPort = port;
    const plainHttpOutcome = await new Promise<'closed' | 'response'>((resolvePromise) => {
      const request = httpRequest({ host: '127.0.0.1', port: httpPort, path: '/internal/health', method: 'GET' }, (response) => {
        response.resume();
        response.once('end', () => resolvePromise('response'));
      });
      request.once('error', () => resolvePromise('closed'));
      request.end();
    });
    assert.equal(plainHttpOutcome, 'closed', 'plain HTTP cannot speak to the TLS listener');

    await stop(active);
    active = undefined;
    const unavailablePort = await unusedPort();
    const before = Date.now();
    await assert.rejects(requestPrivateFaceService(`https://localhost:${unavailablePort}/internal/health`, { method: 'GET', headers }, 400, makeFiles()));
    assert.ok(Date.now() - before < 1_500, 'unavailable service returns within the bounded deadline');

    const bypass = spawnSync(python, ['-c', 'import app.main'], {
      cwd: faceServiceRoot,
      env: { ...process.env, NODE_ENV: 'production', RENDER: 'true', RENDER_SERVICE_ID: 'face-test', FACE_SERVICE_MODE: 'private-hosted', FACE_SERVICE_TLS_ACTIVE: '' },
      encoding: 'utf8',
    });
    assert.notEqual(bypass.status, 0, 'direct plain-HTTP Uvicorn app import fails in private-hosted mode');
    assert.match(`${bypass.stdout}${bypass.stderr}`, /PRIVATE_HOSTED_TLS_REQUIRED/);

    const missingTls = spawnSync(python, ['-c', 'from app.private_server import run_private_tls; run_private_tls(host="127.0.0.1", port=0)'], {
      cwd: faceServiceRoot,
      env: { ...process.env, NODE_ENV: 'production', RENDER: 'true', RENDER_SERVICE_ID: 'face-test', FACE_SERVICE_MODE: 'private-hosted',
        FACE_SERVICE_DEPLOYMENT_ENV: 'staging', FACE_SERVICE_CLIENT_CERT_SHA256: certificateFingerprint(validClient),
        FACE_SERVICE_TLS_CERT_FILE: '', FACE_SERVICE_TLS_KEY_FILE: '', FACE_SERVICE_CLIENT_CA_FILE: '' },
      encoding: 'utf8',
    });
    assert.notEqual(missingTls.status, 0, 'private TLS entrypoint refuses startup without certificates');
    assert.match(`${missingTls.stdout}${missingTls.stderr}`, /PRIVATE_TLS_CONFIG_INVALID/);

    const mismatchedServerKey = spawnSync(python, ['-c', 'from app.private_server import run_private_tls; run_private_tls(host="127.0.0.1", port=0)'], {
      cwd: faceServiceRoot,
      env: { ...process.env, NODE_ENV: 'production', RENDER: 'true', RENDER_SERVICE_ID: 'face-test', FACE_SERVICE_MODE: 'private-hosted',
        FACE_SERVICE_DEPLOYMENT_ENV: 'staging', FACE_SERVICE_CLIENT_CERT_SHA256: certificateFingerprint(validClient),
        FACE_SERVICE_TLS_CERT_FILE: validServer.cert, FACE_SERVICE_TLS_KEY_FILE: wrongSanServer.key, FACE_SERVICE_CLIENT_CA_FILE: clientCa.cert },
      encoding: 'utf8',
    });
    assert.notEqual(mismatchedServerKey.status, 0, 'private TLS entrypoint refuses a mismatched server certificate/key pair');
    assert.match(`${mismatchedServerKey.stdout}${mismatchedServerKey.stderr}`, /KEY_VALUES_MISMATCH|key values mismatch|PRIVATE_TLS/i);
    console.log('[PASS] Local HTTPS/mTLS health integration, TLS negative cases, app authentication, plain-HTTP refusal, and bounded outage. No biometric route/model called.');
  } finally {
    await stop(active);
    rmSync(directory, { recursive: true, force: true });
  }
}

void run().catch((error) => { console.error(error); process.exitCode = 1; });
