import assert from 'node:assert/strict';
import { shouldShowLocalScanDiagnostics } from './localScanDiagnostics.mjs';

assert.equal(shouldShowLocalScanDiagnostics({ enabled: true, apiBaseUrl: 'http://127.0.0.1:5050', pageHostname: 'localhost' }), true);
assert.equal(shouldShowLocalScanDiagnostics({ enabled: false, apiBaseUrl: 'http://127.0.0.1:5050', pageHostname: 'localhost' }), false);
assert.equal(shouldShowLocalScanDiagnostics({ enabled: true, apiBaseUrl: 'https://ait-ncc-backend.onrender.com', pageHostname: 'localhost' }), false);
assert.equal(shouldShowLocalScanDiagnostics({ enabled: true, apiBaseUrl: 'http://127.0.0.1:5050', pageHostname: 'ait-ncc-public-preview.netlify.app' }), false);
console.log('[PASS] Scan diagnostics UI is absent unless explicitly enabled with both page and API on loopback.');
