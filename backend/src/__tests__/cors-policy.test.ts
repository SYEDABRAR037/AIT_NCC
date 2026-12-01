import assert from 'node:assert/strict';
import express from 'express';
import { AddressInfo } from 'node:net';
import {
  createCorsMiddleware,
  DEFAULT_ALLOWED_CORS_ORIGINS,
  parseCorsOrigins,
} from '../corsPolicy';

async function withCorsServer<T>(
  configuredOrigins: string | undefined,
  run: (baseUrl: string) => Promise<T>,
): Promise<T> {
  const app = express();
  app.use(createCorsMiddleware(configuredOrigins));
  app.get('/probe', (_req, res) => res.status(200).json({ ok: true }));

  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    const address = server.address() as AddressInfo;
    return await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error && (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING') {
          reject(error);
          return;
        }
        resolve();
      });
    });
  }
}

async function run(): Promise<void> {
  const productionOrigin = 'https://ait-ncc-public-preview.netlify.app';
  const stagingOrigin = 'https://ncc-staging--ait-ncc-public-preview.netlify.app';
  const configured = `${productionOrigin}/ , ${stagingOrigin}`;
  const parsed = parseCorsOrigins(configured);

  assert.deepEqual([...parsed], [productionOrigin, stagingOrigin]);
  assert.ok(!parseCorsOrigins(undefined).has(productionOrigin));
  assert.throws(() => parseCorsOrigins('https://example.com/path'), /valid HTTP\(S\) origins/);
  assert.throws(() => parseCorsOrigins(' , '), /at least one valid/);

  await withCorsServer(configured, async (baseUrl) => {
    for (const origin of [productionOrigin, stagingOrigin]) {
      const response = await fetch(`${baseUrl}/probe`, { headers: { Origin: origin } });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { ok: true });
      assert.equal(response.headers.get('access-control-allow-origin'), origin);
      assert.equal(response.headers.get('access-control-allow-credentials'), 'true');
    }

    const noOrigin = await fetch(`${baseUrl}/probe`);
    assert.equal(noOrigin.status, 200);
    assert.deepEqual(await noOrigin.json(), { ok: true });
    assert.equal(noOrigin.headers.get('access-control-allow-origin'), null);

    const unrelated = await fetch(`${baseUrl}/probe`, {
      headers: { Origin: 'https://unrelated-origin.example' },
    });
    assert.equal(unrelated.status, 403);
    assert.deepEqual(await unrelated.json(), {
      success: false,
      message: 'Request origin is not allowed.',
    });
    assert.equal(unrelated.headers.get('access-control-allow-origin'), null);
  });

  // A service with an explicit origin list honors that list without silently
  // inheriting other deployment environments' defaults.
  assert.deepEqual(parseCorsOrigins(stagingOrigin), new Set([stagingOrigin]));
  assert.equal(DEFAULT_ALLOWED_CORS_ORIGINS.some((origin: string) => origin === productionOrigin), false);
  console.log('[PASS] CORS policy parsing, allowed origins, no-origin requests, and controlled rejection');
}

void run().catch((error: unknown) => {
  console.error('[FAIL] CORS policy tests', error);
  process.exitCode = 1;
});
