// Render views headlessly and save PNGs to shots/, so an agent without a
// screen (cloud session) can SEE what it changed.
//
//   npm install && npx playwright install chromium   (once)
//   npm run shot                    -> all presets below
//   npm run shot -- "t=7&cam=0,3,0,1.2,0.05" morning   -> one custom view
//
// Without a working browser (cloud sessions): node tools/glshot.mjs renders the
// island level with Mesa's software OpenGL instead (see that file).
//
// URL params: t=hour of day, cam=x,heightAboveGround,z,yaw,pitch, exp=exposure, q=res scale
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
import { serve } from './serve.mjs';

const PRESETS = {
  afternoon: 't=16.5',
  sunset: 't=17.75&cam=0,8,0,-1.2,0.05',
  noon_aerial: 't=12&cam=0,180,0,0.6,-0.25',
  night: 't=22',
  clouds: 't=15&cam=0,6,0,2.4,0.32',
  sunset_sun: 't=17.95&cam=0,8,0,1.94,0.1',
  night_sky: 't=22&cam=0,6,0,-2.09,0.75',
  moonlit: 't=23&cam=0,120,0,-2.6,-0.12',
  forest: 't=10&cam=0,20,0,2.2,-0.08',
  dusk: 't=18.05&cam=0,8,0,-1.2,0.12',
  // the Saltglass Key level (names starting with island_ load /island/)
  island_beach: 't=16.3',
  island_station: 't=16.3&cam=3,1.7,-97,-0.3,0.25',
  island_hall: 't=16.3&cam=-3,1.7,-174,-0.35,0.12',
};

const [, , customQuery, customName] = process.argv;
const views = customQuery ? { [customName || 'custom']: customQuery } : PRESETS;

const port = 8123;
const server = await serve(port);
await mkdir('shots', { recursive: true });
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
page.on('console', (m) => { if (m.type() === 'error') console.log('[browser error]', m.text()); });
page.on('pageerror', (e) => console.log('[page error]', e.message));

let failed = false;
for (const [name, query] of Object.entries(views)) {
  const dir = name.startsWith('island_') ? 'island/' : '';
  const url = `http://localhost:${port}/${dir}?shot=1&q=1&${query}`;
  const t0 = Date.now();
  await page.goto(url);
  try {
    await page.waitForFunction(() => window.__ready || window.__error, null, { timeout: 180000 });
  } catch {
    console.log(`✗ ${name}: timed out`);
    failed = true;
    continue;
  }
  const err = await page.evaluate(() => window.__error);
  if (err) { console.log(`✗ ${name}:\n${err}`); failed = true; continue; }
  await page.screenshot({ path: `shots/${name}.png` });
  console.log(`✓ shots/${name}.png  (${((Date.now() - t0) / 1000).toFixed(1)}s)  ${url}`);
}

await browser.close();
server.close();
process.exit(failed ? 1 : 0);
