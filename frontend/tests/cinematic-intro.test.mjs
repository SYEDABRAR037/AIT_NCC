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
  assert.match(styles, /object-fit:\s*contain/);
  assert.match(styles, /max-width:\s*600px[^}]*orientation:\s*portrait/s);
});
