import './test-isolation-guard';
import assert from 'node:assert/strict';
import express from 'express';
import { AddressInfo } from 'node:net';
import { prisma } from '../db';
import publicRoutes from '../routes/public.routes';

async function run(): Promise<void> {
  const originalFindMany = prisma.platoon.findMany;
  const originalConsoleError = console.error;
  const app = express();
  app.use('/api/public', publicRoutes);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${address.port}/api/public/platoons`;
  let query: any;

  try {
    (prisma.platoon as any).findMany = async (args: any) => {
      query = args;
      return [{ name: 'Bravo', description: 'private description' }, { name: ' alpha ' }, { name: 'Alpha' }, { name: '   ' }];
    };
    const response = await fetch(url); // No Authorization header: public registration access.
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') || '', /application\/json/);
    assert.deepEqual(await response.json(), { success: true, platoons: ['alpha', 'Bravo'] });
    assert.deepEqual(query, { orderBy: { name: 'asc' }, select: { name: true } });
    console.log('[PASS] Public platoon endpoint is unauthenticated, alphabetic, and returns names only.');

    (prisma.platoon as any).findMany = async () => [];
    const emptyResponse = await fetch(url);
    assert.equal(emptyResponse.status, 200);
    assert.deepEqual(await emptyResponse.json(), { success: true, platoons: [] });
    console.log('[PASS] Empty platoon configuration returns a successful empty list.');

    let safeLog = '';
    console.error = (...args: unknown[]) => { safeLog += args.map(String).join(' '); };
    (prisma.platoon as any).findMany = async () => { throw new Error('synthetic private database detail'); };
    const failureResponse = await fetch(url);
    assert.equal(failureResponse.status, 500);
    assert.deepEqual(await failureResponse.json(), { success: false, message: 'Unable to load current platoon options.' });
    assert.doesNotMatch(safeLog, /synthetic private database detail/);
    console.log('[PASS] Database failure returns safe JSON and does not log database details.');
  } finally {
    console.error = originalConsoleError;
    (prisma.platoon as any).findMany = originalFindMany;
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

run().catch((error) => {
  console.error('[FAIL] Public platoon endpoint tests failed:', error instanceof Error ? error.message : 'unknown assertion error');
  process.exitCode = 1;
});
