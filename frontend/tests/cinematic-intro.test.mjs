import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const component = await readFile(new URL('../src/components/cinematic/CinematicIntro.tsx', import.meta.url), 'utf8');
const styles = await readFile(new URL('../src/styles/cinematic.css', import.meta.url), 'utf8');
const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const image = await readFile(new URL('../public/assets/ncc-campus-splash.png', import.meta.url));

test('cinematic intro uses the supplied campus art without duplicating its embedded branding', () => {
  assert.ok(image.byteLength > 1_000_000);
  assert.match(component, /src="\/assets\/ncc-campus-splash\.png"/);
  assert.match(html, /rel="preload" as="image" href="\/assets\/ncc-campus-splash\.png"/);
  assert.doesNotMatch(component, /ncc_logo\.png|ait_logo\.gif|NCC DIGITAL COMMAND|Army Institute of Technology, Pune/);
  assert.doesNotMatch(styles, /cinematic-background-image[^}]*filter:\s*blur/s);
});

test('cinematic intro preserves the dynamic progress and reveal states', () => {
  assert.match(component, /setProgress\(\(prev\)/);
  assert.match(component, /width: `\$\{progress\}%`/);
  assert.match(component, /\{progress\}%/);
  assert.match(component, /INITIALIZING COMMAND UNIT/);
  assert.match(component, /setStage\('revealing'\)/);
  assert.match(styles, /object-fit:\s*cover/);
  assert.match(styles, /max-width:\s*600px[^}]*orientation:\s*portrait/s);
  assert.match(styles, /cinematic-background-image\s*\{[^}]*object-fit:\s*contain/s);
});

test('cinematic intro fills the viewport and restores page scrolling when it closes', () => {
  assert.match(styles, /\.cinematic-container\s*\{[^}]*position:\s*fixed;[^}]*inset:\s*0;[^}]*width:\s*auto;[^}]*height:\s*auto;[^}]*margin:\s*0;[^}]*border:\s*0;/s);
  assert.match(component, /documentElement\.style\.overflow\s*=\s*'hidden'/);
  assert.match(component, /body\.style\.overflow\s*=\s*'hidden'/);
  assert.match(component, /body\.style\.position\s*=\s*'fixed'/);
  assert.match(component, /documentElement\.style\.overflow\s*=\s*previousDocumentOverflow/);
  assert.match(component, /body\.style\.overflow\s*=\s*previousBodyOverflow/);
  assert.match(component, /window\.scrollTo\(scrollX, scrollY\)/);
  assert.match(component, /const isDone = stage === 'done'/);
});
