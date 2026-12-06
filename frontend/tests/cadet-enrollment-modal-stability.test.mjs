import assert from 'node:assert/strict';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { createServer } from 'vite';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const originalFetch = globalThis.fetch;
const originalLocalStorage = globalThis.localStorage;
const originalSessionStorage = globalThis.sessionStorage;
const originalNavigator = globalThis.navigator;
const originalActEnvironment = globalThis.IS_REACT_ACT_ENVIRONMENT;
let statusFetches = 0;
let cameraRequests = 0;
let renderer;
let vite;

globalThis.localStorage = { getItem: () => null, removeItem: () => undefined };
globalThis.sessionStorage = { getItem: () => null, removeItem: () => undefined };
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { mediaDevices: { getUserMedia: async () => { cameraRequests += 1; throw new Error('Camera should not start without consent.'); } } },
});
globalThis.fetch = async (url) => {
  if (String(url).includes('/api/biometric/status')) {
    statusFetches += 1;
    return {
      ok: true,
      status: 200,
      json: async () => ({ success: true, hasActiveConsent: false, enrollmentStatus: 'NOT_ENROLLED' }),
    };
  }
  throw new Error(`Unexpected request in modal stability test: ${url}`);
};

try {
  vite = await createServer({
    configFile: './vite.config.ts',
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
  });
  const { FaceEnrollmentModal } = await vite.ssrLoadModule('/src/components/attendance/FaceEnrollmentModal.tsx');
  const stableProps = {
    cadetId: 'SYNTH-CADET-1',
    cadetName: 'Synthetic Cadet',
    regimentalNumber: 'LOCAL-CDT-0001',
    selfService: true,
    onClose: () => undefined,
  };
  const Parent = ({ tick }) => {
    void tick;
    return React.createElement(FaceEnrollmentModal, stableProps);
  };

  await act(async () => {
    renderer = TestRenderer.create(React.createElement(React.StrictMode, null, React.createElement(Parent, { tick: 0 })));
    await wait(50);
  });
  const initialFetches = statusFetches;
  assert.ok(initialFetches >= 1 && initialFetches <= 2, 'opening fetches enrollment status once, with at most the expected StrictMode development replay');

  const startedAt = Date.now();
  let tick = 0;
  while (Date.now() - startedAt < 2200) {
    tick += 1;
    await act(async () => {
      renderer.update(React.createElement(React.StrictMode, null, React.createElement(Parent, { tick })));
      await wait(50);
    });
  }

  assert.equal(statusFetches, initialFetches, 'parent updates do not repeat status fetches');
  assert.equal(cameraRequests, 0, 'modal does not start a camera without an explicit button action');
  await act(async () => { renderer.unmount(); });
  console.log(`[PASS] ${tick} parent updates over ${Date.now() - startedAt}ms caused no repeated status fetch or camera start.`);
} finally {
  if (renderer) await act(async () => { renderer.unmount(); });
  if (vite) await vite.close();
  globalThis.fetch = originalFetch;
  if (originalNavigator === undefined) delete globalThis.navigator;
  else Object.defineProperty(globalThis, 'navigator', { configurable: true, value: originalNavigator });
  if (originalLocalStorage === undefined) delete globalThis.localStorage;
  else globalThis.localStorage = originalLocalStorage;
  if (originalSessionStorage === undefined) delete globalThis.sessionStorage;
  else globalThis.sessionStorage = originalSessionStorage;
  if (originalActEnvironment === undefined) delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  else globalThis.IS_REACT_ACT_ENVIRONMENT = originalActEnvironment;
}
