import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseJsonApiResponse,
  resolveApiBaseUrl,
  resolveApiRequestUrl,
} from './apiBaseUrl.mjs';

const require = createRequire(import.meta.url);
const { resolveBuildConfiguration, generateNetlifyFiles } = require('../../scripts/generate-redirects.cjs');
const productionBackend = 'https://ait-ncc-backend.onrender.com';
const stagingBackend = 'https://ait-ncc-backend-staging.onrender.com';
const publicEndpoints = [
  '/api/public/stats',
  '/api/public/notices',
  '/api/public/achievements',
];

assert.equal(resolveApiBaseUrl({ envUrl: productionBackend, previewMode: false }), productionBackend);
assert.equal(resolveApiBaseUrl({ envUrl: stagingBackend, previewMode: false }), stagingBackend);
assert.equal(resolveApiBaseUrl({ envUrl: 'https://preview.invalid', previewMode: true }), '');
assert.equal(resolveApiBaseUrl({ savedBase: ' https://saved.invalid/ ' }), 'https://saved.invalid');
assert.equal(resolveApiBaseUrl({ windowBase: 'https://injected.invalid/' }), 'https://injected.invalid');
assert.equal(resolveApiBaseUrl({ hostname: 'localhost' }), '');

for (const endpoint of publicEndpoints) {
  assert.equal(resolveApiRequestUrl(endpoint, { apiBaseUrl: productionBackend, hostname: 'ait-ncc-public-preview.netlify.app' }), `${productionBackend}${endpoint}`);
  assert.equal(resolveApiRequestUrl(endpoint, { apiBaseUrl: stagingBackend, hostname: 'ncc-staging--ait-ncc-public-preview.netlify.app' }), `${stagingBackend}${endpoint}`);
}
assert.throws(
  () => resolveApiRequestUrl('/api/public/stats', { apiBaseUrl: '', hostname: 'deploy-preview-12--ait-ncc-public-preview.netlify.app' }),
  /API configuration error.*refusing to send an API request to the frontend origin/
);
assert.equal(resolveApiRequestUrl('/api/public/stats', { apiBaseUrl: '', hostname: 'localhost' }), '/api/public/stats');

const productionEnv = {
  CONTEXT: 'production',
  BRANCH: 'main',
  NCC_PRODUCTION_API_MODE: 'true',
  VITE_PUBLIC_PREVIEW_MODE: 'false',
  NCC_PUBLIC_PREVIEW_MODE: 'false',
  VITE_API_BASE_URL: productionBackend,
};
const stagingEnv = {
  CONTEXT: 'branch-deploy',
  BRANCH: 'ncc-staging',
  NCC_STAGING_API_MODE: 'true',
  VITE_PUBLIC_PREVIEW_MODE: 'false',
  NCC_PUBLIC_PREVIEW_MODE: 'false',
  VITE_API_BASE_URL: stagingBackend,
};
const previewEnv = {
  CONTEXT: 'deploy-preview',
  BRANCH: 'codex/ncc-homepage-api-routing-20261201',
  VITE_PUBLIC_PREVIEW_MODE: 'true',
  NCC_PUBLIC_PREVIEW_MODE: 'true',
};

const productionConfig = resolveBuildConfiguration(productionEnv);
assert.equal(productionConfig.isProductionApiBuild, true);
assert.equal(productionConfig.isPublicPreview, false);
assert.equal(productionConfig.targetUrl, productionBackend);
const stagingConfig = resolveBuildConfiguration(stagingEnv);
assert.equal(stagingConfig.isStagingApiBuild, true);
assert.equal(stagingConfig.isProductionApiBuild, false);
assert.equal(stagingConfig.isPublicPreview, false);
assert.equal(stagingConfig.targetUrl, stagingBackend);
const previewConfig = resolveBuildConfiguration(previewEnv);
assert.equal(previewConfig.isPublicPreview, true);
assert.equal(previewConfig.targetUrl, '');

assert.throws(
  () => resolveBuildConfiguration({ ...productionEnv, VITE_API_BASE_URL: undefined }),
  /main production deploy is missing its explicit production API build configuration/
);
assert.throws(
  () => resolveBuildConfiguration({ ...productionEnv, VITE_PUBLIC_PREVIEW_MODE: 'true' }),
  /main production deploy is missing its explicit production API build configuration/
);
assert.throws(
  () => resolveBuildConfiguration({ ...productionEnv, VITE_API_BASE_URL: stagingBackend }),
  /main production deploy is missing its explicit production API build configuration/
);

const rootNetlifyConfig = fs.readFileSync(new URL('../../../netlify.toml', import.meta.url), 'utf8');
const frontendNetlifyConfig = fs.readFileSync(new URL('../../../frontend/netlify.toml', import.meta.url), 'utf8');
for (const [label, config] of [['repository root', rootNetlifyConfig], ['frontend config', frontendNetlifyConfig]]) {
  const productionCommand = config.match(/\[context\.production\][\s\S]*?command\s*=\s*"([^"]+)"/)?.[1] || '';
  assert.ok(productionCommand.includes('NCC_PRODUCTION_API_MODE=true'), `${label} production command must explicitly select production API mode`);
  assert.ok(productionCommand.includes('VITE_PUBLIC_PREVIEW_MODE=false'), `${label} production command must not inherit public-preview mode`);
  assert.ok(productionCommand.includes(`VITE_API_BASE_URL=${productionBackend}`), `${label} production command must use the production backend`);
  const stagingCommand = config.match(/\[context\.ncc-staging\][\s\S]*?command\s*=\s*"([^"]+)"/)?.[1] || '';
  assert.ok(stagingCommand.includes('NCC_STAGING_API_MODE=true'), `${label} staging command must remain explicit`);
  assert.ok(stagingCommand.includes(`VITE_API_BASE_URL=${stagingBackend}`), `${label} staging must not use production backend`);
}

const outputs = Object.fromEntries(['production', 'staging', 'preview'].map((name) => [
  name,
  fs.mkdtempSync(path.join(os.tmpdir(), `ncc-${name}-api-build-`)),
]));
try {
  generateNetlifyFiles(productionEnv, outputs.production);
  generateNetlifyFiles(stagingEnv, outputs.staging);
  generateNetlifyFiles(previewEnv, outputs.preview);

  const productionRedirects = fs.readFileSync(path.join(outputs.production, '_redirects'), 'utf8');
  const productionHeaders = fs.readFileSync(path.join(outputs.production, '_headers'), 'utf8');
  assert.ok(productionRedirects.indexOf(`/api/*  ${productionBackend}/api/:splat  200!`) < productionRedirects.indexOf('/*    /index.html   200'));
  assert.ok(productionHeaders.includes(`connect-src 'self' ${new URL(productionBackend).origin}`));
  assert.ok(!productionHeaders.includes('X-Robots-Tag: noindex'));
  assert.equal(productionEnv.VITE_PUBLIC_PREVIEW_MODE, 'false');

  const stagingRedirects = fs.readFileSync(path.join(outputs.staging, '_redirects'), 'utf8');
  const stagingHeaders = fs.readFileSync(path.join(outputs.staging, '_headers'), 'utf8');
  assert.ok(stagingRedirects.includes(`/api/*  ${stagingBackend}/api/:splat  200!`));
  assert.ok(stagingHeaders.includes(new URL(stagingBackend).origin));
  assert.ok(!stagingRedirects.includes(productionBackend));

  const previewRedirects = fs.readFileSync(path.join(outputs.preview, '_redirects'), 'utf8');
  const previewResponse = JSON.parse(fs.readFileSync(path.join(outputs.preview, 'api-unavailable.json'), 'utf8'));
  assert.ok(previewRedirects.indexOf('/api/*  /api-unavailable.json  404!') < previewRedirects.indexOf('/*    /index.html   200'));
  assert.equal(previewResponse.success, false);
  assert.match(previewResponse.message, /disabled for this public preview/);
  assert.ok(!previewRedirects.includes(productionBackend));
  assert.ok(!previewRedirects.includes(stagingBackend));
} finally {
  for (const output of Object.values(outputs)) fs.rmSync(output, { recursive: true, force: true });
}

const jsonResponse = new Response('{"success":true}', { headers: { 'content-type': 'application/json; charset=utf-8' } });
assert.deepEqual(await parseJsonApiResponse(jsonResponse, publicEndpoints[0]), { success: true });
const htmlResponse = new Response('<!doctype html><html></html>', { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' } });
await assert.rejects(parseJsonApiResponse(htmlResponse, publicEndpoints[0]), /expected JSON but received text\/html[^\n]*\(HTTP 200\)/);

console.log('Production, staging, deploy-preview API routing and JSON response tests passed.');
