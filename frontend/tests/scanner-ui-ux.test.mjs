import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const scanner = readFileSync(new URL('../src/components/attendance/CircularFaceScanner.tsx', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../src/components/attendance/CircularFaceScanner.css', import.meta.url), 'utf8');
const frontendRoot = fileURLToPath(new URL('..', import.meta.url));

test('scanner diagnostics are collapsed by default and bounded to a scrollable 200px panel', () => {
  assert.match(scanner, /const \[diagnosticsOpen, setDiagnosticsOpen\] = useState<boolean>\(false\)/);
  assert.match(scanner, /aria-expanded=\{diagnosticsOpen\}/);
  assert.match(scanner, /aria-controls="scanner-diagnostics-details"/);
  assert.match(scanner, /id="scanner-diagnostics-details" className="scanner-diagnostics-box"/);
  assert.match(styles, /\.scanner-diagnostics-box\s*\{[^}]*height:\s*200px;[^}]*max-height:\s*200px;[^}]*overflow:\s*auto;/s);
});

test('scanner controls stay in a sticky top bar and the screen uses a viewport sized layout', () => {
  assert.match(scanner, /className="circular-scanner-header-actions"/);
  assert.match(scanner, /Switch to Manual/);
  assert.match(scanner, /End Attendance/);
  assert.match(scanner, /aria-label="Close scanner"/);
  assert.match(styles, /\.circular-scanner-header\s*\{[^}]*position:\s*sticky;/s);
  assert.match(styles, /\.circular-scanner-shell\s*\{[^}]*height:\s*100dvh;[^}]*max-height:\s*100dvh;/s);
  assert.match(styles, /\.circular-scanner-backdrop\s*\{[^}]*overflow:\s*hidden;/s);
  assert.match(styles, /grid-template-columns:\s*minmax\(320px, 1\.35fr\) minmax\(280px, 0\.95fr\)/);
  assert.match(styles, /@media \(max-width: 900px\)[\s\S]*?display:\s*flex;[\s\S]*?flex-direction:\s*column;[\s\S]*?overflow:\s*hidden;/);
  assert.match(styles, /\.circular-side-panel\s*\{[^}]*max-height:\s*min\(34vh, 300px\);[^}]*overflow-x:\s*hidden;[^}]*overflow-y:\s*auto;/s);
  assert.match(styles, /\.circular-side-panel\s*\{\s*max-height:\s*clamp\(138px, 24vh, 220px\);\s*\}/);
});

test('restart camera recovery action is in the sticky header, above the side panel', () => {
  const header = scanner.slice(scanner.indexOf('className="circular-scanner-header-actions"'), scanner.indexOf('</header>'));
  const stage = scanner.slice(scanner.indexOf('className="circular-viewport-stage"'), scanner.indexOf('className="circular-side-panel"'));
  assert.match(header, /cameraRestartRequired[\s\S]*?circular-scanner-restart-action[\s\S]*?Restart camera/);
  assert.match(stage, /cameraRestartRequired[\s\S]*?circular-scanner-restart-action-desktop[\s\S]*?Restart camera/);
  assert.match(styles, /\.circular-scanner-restart-action\s*\{\s*display:\s*none;\s*\}/);
  assert.match(styles, /@media \(max-width: 900px\)[\s\S]*?\.circular-scanner-restart-action\s*\{\s*display:\s*inline-flex/);
  assert.match(styles, /@media \(max-width: 900px\)[\s\S]*?\.circular-scanner-restart-action-desktop\s*\{\s*display:\s*none;/);
});

test('scanner code does not move focus or page scroll as state updates arrive', () => {
  assert.doesNotMatch(scanner, /scrollIntoView|window\.scrollTo|document\.scrollingElement/);
  assert.doesNotMatch(scanner, /\.focus\s*\(|autoFocus|scrollIntoView|scrollTo\s*\(|scrollTop/i);
});

test('ending asks for confirmation, stops the camera, and offers camera restart after failure', () => {
  assert.match(scanner, /window\.confirm\('End this attendance session\?/);
  assert.match(scanner, /const cameraWasLive = Boolean\(streamRef\.current\);[\s\S]*?stopCameraStream\(\);[\s\S]*?\/end/);
  assert.match(scanner, /setCameraRestartRequired\(cameraWasLive\)/);
  assert.match(scanner, /cameraRestartRequired && \([\s\S]*?Restart camera/);
  assert.match(scanner, /const handleRestartCamera = async/);
});

test('attendance confirmation uses the required text and resets after two seconds', () => {
  assert.match(scanner, /const SUCCESS_CONFIRMATION_MS = 2000/);
  assert.match(scanner, /\}, SUCCESS_CONFIRMATION_MS\);/);
  assert.match(scanner, /\$\{lastMatched\.regimentalNumber\} — \$\{lastMatched\.fullName\} — Marked Present/);
  assert.match(scanner, /setScannerState\('SUCCESS'\);[\s\S]*?scheduleAutoReady\(\)/);
  assert.match(scanner, /Simulation preview — no attendance recorded/);
});

const require = createRequire(import.meta.url);
let playwrightAvailable = true;
try {
  require.resolve('playwright');
} catch {
  playwrightAvailable = false;
}

test('Playwright scanner layout at desktop and requested mobile viewports', { skip: !playwrightAvailable }, async (t) => {
  const { chromium } = require('playwright');
  const { createServer } = await import('vite');
  const harnessName = '__scanner_ui_ux_layout_harness__.tsx';
  const harnessPath = path.join(frontendRoot, 'src', harnessName);
  const harnessHtmlPath = path.join(frontendRoot, '__scanner_ui_ux_layout_test__.html');
  const screenshotDir = process.env.SCANNER_LAYOUT_SCREENSHOT_DIR || '/tmp/ncc-scanner-ui-ux-screenshots';
  mkdirSync(screenshotDir, { recursive: true });
  writeFileSync(harnessPath, `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import './styles/index.css';
    import { CircularFaceScanner } from './components/attendance/CircularFaceScanner';
    createRoot(document.getElementById('root')!).render(<CircularFaceScanner
      session={{ id: 'layout-session', title: 'Layout Verification', activity: 'Parade', date: '2026-12-06', expectedCount: 12, presentCount: 4, status: 'ACTIVE' }}
      onClose={() => {}}
      onSessionUpdated={() => {}}
    />);
  `);
  writeFileSync(harnessHtmlPath, '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/src/__scanner_ui_ux_layout_harness__.tsx"></script></body></html>');

  const vite = await createServer({
    root: frontendRoot,
    configFile: path.join(frontendRoot, 'vite.config.ts'),
    server: { host: '127.0.0.1', port: 0, strictPort: false },
    logLevel: 'error',
  });
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  try {
    await vite.listen();
    const port = vite.httpServer.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;
    const viewports = [
      { name: 'desktop-1280x720', width: 1280, height: 720, mobile: false },
      { name: 'mobile-390x844', width: 390, height: 844, mobile: true },
      { name: 'mobile-360x640', width: 360, height: 640, mobile: true },
      { name: 'tablet-768x1024', width: 768, height: 1024, mobile: true },
    ];

    for (const viewport of viewports) {
      await t.test(viewport.name, async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          permissions: ['camera'],
        });
        const page = await context.newPage();
        const apiCalls = [];
        let endSessionConfirmed = false;
        page.on('dialog', async (dialog) => {
          endSessionConfirmed = dialog.type() === 'confirm';
          await dialog.accept();
        });
        await page.route('**/api/**', async (route) => {
          const url = new URL(route.request().url());
          apiCalls.push(url.pathname);
          let body = { success: true };
          let status = 200;
          if (url.pathname === '/api/biometric/policy') body = { providerCleared: true, biometricEnabled: true };
          else if (url.pathname.endsWith('/start')) body = { session: { status: 'ACTIVE' }, operatorLock: { leaseToken: 'layout-test-lease' } };
          else if (url.pathname.endsWith('/live-stats')) body = { stats: { expected: 12, present: 4, remaining: 8 }, sessionStatus: 'ACTIVE' };
          else if (url.pathname.endsWith('/eligible-cadets')) body = { cadets: [] };
          else if (url.pathname.endsWith('/end')) {
            status = 503;
            body = { message: 'Simulated end failure for layout verification.' };
          }
          await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
        });

        await page.goto(`${baseUrl}/__scanner_ui_ux_layout_test__.html`);
        await page.getByText('Camera: Live').waitFor({ timeout: 10000 });
        const topControls = [page.getByRole('button', { name: 'Switch to Manual' }), page.getByRole('button', { name: 'End Attendance' }), page.getByRole('button', { name: 'Close scanner' })];
        for (const control of topControls) {
          const box = await control.boundingBox();
          assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height, 'top-bar control must fit inside the viewport');
          assert.equal(await control.isVisible(), true);
        }

        const geometry = await page.evaluate(() => {
          const ring = document.querySelector('.circular-ring-wrapper').getBoundingClientRect();
          const stats = document.querySelector('.circular-stat-grid').getBoundingClientRect();
          const intersects = ring.left < stats.right && ring.right > stats.left && ring.top < stats.bottom && ring.bottom > stats.top;
          return { intersects, documentHeight: document.documentElement.scrollHeight, viewportHeight: window.innerHeight };
        });
        assert.equal(geometry.intersects, false, 'attendance counters must not overlap the camera circle');
        assert.ok(geometry.documentHeight <= geometry.viewportHeight, `document scrollHeight ${geometry.documentHeight} must not exceed innerHeight ${geometry.viewportHeight}`);

        await page.screenshot({ path: path.join(screenshotDir, `${viewport.name}-ready.png`), fullPage: true });
        await page.getByRole('button', { name: 'End Attendance' }).click();
        await page.getByText('Simulated end failure for layout verification.').waitFor();
        assert.equal(endSessionConfirmed, true, 'End Attendance must show and accept confirmation');
        const restart = page.getByRole('button', { name: 'Restart camera' });
        await restart.waitFor({ state: 'visible' });
        const restartBox = await restart.boundingBox();
        assert.ok(restartBox && restartBox.x >= 0 && restartBox.y >= 0 && restartBox.x + restartBox.width <= viewport.width && restartBox.y + restartBox.height <= viewport.height, 'Restart camera must be fully inside the viewport');
        for (const control of topControls) {
          const box = await control.boundingBox();
          assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height, 'top-bar controls must remain inside the viewport after end failure');
        }
        if (viewport.mobile) {
          const receivesTap = await page.evaluate(({ x, y }) => {
            const hit = document.elementFromPoint(x, y);
            const button = document.querySelector('[data-testid="restart-camera-mobile"]');
            return Boolean(button && hit && (hit === button || button.contains(hit)));
          }, { x: restartBox.x + restartBox.width / 2, y: restartBox.y + restartBox.height / 2 });
          assert.equal(receivesTap, true, 'Restart camera must be the topmost element at its center point');
        }
        await page.screenshot({ path: path.join(screenshotDir, `${viewport.name}-end-failure.png`), fullPage: true });
        if (viewport.mobile) {
          const afterFailure = await page.evaluate(() => ({
            documentHeight: document.documentElement.scrollHeight,
            viewportHeight: window.innerHeight,
            ring: document.querySelector('.circular-ring-wrapper').getBoundingClientRect().toJSON(),
            stats: document.querySelector('.circular-stat-grid').getBoundingClientRect().toJSON(),
          }));
          assert.ok(afterFailure.documentHeight <= afterFailure.viewportHeight, 'end-failure state must not cause page scrolling');
          assert.equal(
            afterFailure.ring.left < afterFailure.stats.right && afterFailure.ring.right > afterFailure.stats.left && afterFailure.ring.top < afterFailure.stats.bottom && afterFailure.ring.bottom > afterFailure.stats.top,
            false,
            'counters must remain outside the camera circle after end failure',
          );
          await restart.click();
          await page.getByText('Camera: Live').waitFor();
        }
        assert.ok(apiCalls.includes('/api/attendance/sessions/layout-session/end'));
        await context.close();
      });
    }
  } finally {
    await browser.close();
    await vite.close();
    rmSync(harnessPath, { force: true });
    rmSync(harnessHtmlPath, { force: true });
  }
});
