import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { generateNetlifyFiles } = require('./scripts/generate-redirects.cjs');
const netlifyConfig = readFileSync(new URL('../netlify.toml', import.meta.url), 'utf8');
const temporaryRoot = mkdtempSync(path.join(os.tmpdir(), 'ncc-netlify-headers-test-'));

const assertCommonHeaders = (headers) => {
  for (const directive of [
    "default-src 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "media-src 'self' blob:",
  ]) assert.ok(headers.includes(directive), `Generated CSP is missing ${directive}`);
};

try {
  assert.match(netlifyConfig, /Strict-Transport-Security\s*=\s*"max-age=31536000"/);
  assert.match(netlifyConfig, /X-Content-Type-Options\s*=\s*"nosniff"/);

  const originalLog = console.log;
  console.log = () => {};
  let production;
  let staging;
  try {
    production = generateNetlifyFiles({
      CONTEXT: 'production',
      BRANCH: 'main',
      NCC_PRODUCTION_API_MODE: 'true',
      VITE_PUBLIC_PREVIEW_MODE: 'false',
      NCC_PUBLIC_PREVIEW_MODE: 'false',
      VITE_API_BASE_URL: 'https://ait-ncc-backend.onrender.com',
    }, path.join(temporaryRoot, 'production'));
    staging = generateNetlifyFiles({
      CONTEXT: 'branch-deploy',
      BRANCH: 'ncc-staging',
      NCC_STAGING_API_MODE: 'true',
      VITE_PUBLIC_PREVIEW_MODE: 'false',
      NCC_PUBLIC_PREVIEW_MODE: 'false',
      VITE_API_BASE_URL: 'https://ait-ncc-backend-staging.onrender.com',
    }, path.join(temporaryRoot, 'staging'));
  } finally {
    console.log = originalLog;
  }

  const productionHeaders = readFileSync(production.headersFile, 'utf8');
  const productionRedirects = readFileSync(production.redirectsFile, 'utf8');
  assertCommonHeaders(productionHeaders);
  assert.match(productionHeaders, /connect-src[^;]*https:\/\/ait-ncc-backend\.onrender\.com/);
  assert.doesNotMatch(productionHeaders, /ait-ncc-backend-staging\.onrender\.com/);
  const productionProxyPosition = productionRedirects.indexOf('/api/*');
  const productionSpaPosition = productionRedirects.indexOf('/*    /index.html   200');
  assert.ok(productionProxyPosition >= 0, 'Production API proxy rule is missing');
  assert.ok(productionSpaPosition > productionProxyPosition, 'Production API proxy must precede the SPA fallback');
  assert.match(productionRedirects, /\/api\/\*\s+https:\/\/ait-ncc-backend\.onrender\.com\/api\/:splat\s+200!/);
  assert.match(productionRedirects, /\/\*\s+\/index\.html\s+200/);

  const stagingHeaders = readFileSync(staging.headersFile, 'utf8');
  const stagingRedirects = readFileSync(staging.redirectsFile, 'utf8');
  assertCommonHeaders(stagingHeaders);
  assert.match(stagingHeaders, /connect-src[^;]*https:\/\/ait-ncc-backend-staging\.onrender\.com/);
  // Camera must be denied on staging — biometric attendance is disabled,
  // no approved feature needs camera access on any build target.
  assert.match(stagingHeaders, /Permissions-Policy:.*camera=\(\)/, 'Staging must deny camera access');
  assert.doesNotMatch(stagingHeaders, /camera=\(self\)/, 'Staging must not grant camera=(self)');
  assert.match(stagingHeaders, /microphone=\(\)/, 'Staging must deny microphone');
  assert.match(stagingHeaders, /geolocation=\(\)/, 'Staging must deny geolocation');
  const proxyPosition = stagingRedirects.indexOf('/api/*');
  const spaPosition = stagingRedirects.indexOf('/*    /index.html   200');
  assert.ok(proxyPosition >= 0, 'Staging API proxy rule is missing');
  assert.ok(spaPosition > proxyPosition, 'Staging API proxy must precede the SPA fallback');
  assert.match(stagingRedirects, /\/api\/\*\s+https:\/\/ait-ncc-backend-staging\.onrender\.com\/api\/:splat\s+200!/);
  assert.doesNotMatch(stagingRedirects.slice(0, spaPosition), /https:\/\/ait-ncc\.onrender\.com/);
} finally {
  rmSync(temporaryRoot, { recursive: true, force: true });
}

console.log('Generated production and staging security-header contract tests passed.');
