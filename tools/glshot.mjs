// Headless screenshots of the island level without a browser:
// node builds the shader and the frame's uniforms exactly like the page,
// tools/glshot.py draws them with Mesa's software OpenGL (llvmpipe).
//
//   Xvfb :99 &  &&  export DISPLAY=:99          (once, any X display works)
//   pip install moderngl pillow                 (once)
//   node tools/glshot.mjs                       -> shots/island_*.png (presets)
//   node tools/glshot.mjs "t=9&cam=0,2,250,0,0" beach   -> one custom view
//
// Params: t hour, cam=x,heightAboveGround,z,yaw,pitch (yaw 0 looks north),
// exp exposure, gun=0 hides the gun, fire=1 shows a shot, w/h size.
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { VERT, FRAG } from '../src/island/shader.js';
import { frameUniforms } from '../src/island/view.js';
import { createGame } from '../src/island/game.js';
import { floorAt, terrainHeight, sunVisibility, isIndoor } from '../src/island/world.js';
import { frameLighting } from '../src/atmosphere.js';

export const PRESETS = {
  island_beach: 't=16.3',
  island_aerial: 't=16.3&cam=60,220,420,0.1,-0.42&gun=0',
  island_forest: 't=16.3&cam=-12,1.7,80,0.3,0.05',
  island_station: 't=16.3&cam=8,1.7,-78,0.15,0.12',
  island_drone: 't=16.3&cam=1,1.7,-90,0.05,0.1&fire=1',
  island_corridor: 't=16.3&cam=0.5,1.7,-130,0.0,0.0',
  island_hall: 't=16.3&cam=0,1.7,-168,0.0,0.08',
  island_hall_inside: 't=16.3&cam=-3,1.7,-174,-0.35,0.12&fire=1',
  island_night: 't=21.5&cam=8,1.7,-78,0.15,0.12',
  island_cliffs: 't=16.3&cam=-40,30,-40,0.35,0.25&gun=0',
  island_boom: 't=16.3&cam=3,1.7,-97,-0.3,0.25&boom=3',
};

export function shotJob(query, out) {
  const q = new URLSearchParams(query);
  const w = +(q.get('w') || 960), h = +(q.get('h') || 540);
  const hour = q.has('t') ? +q.get('t') : 16.3;
  const game = createGame();
  const cam = { ...game.player };
  if (q.has('cam')) {
    const [x, y, z, yaw, pitch] = q.get('cam').split(',').map(Number);
    const f = floorAt(x, z) ?? terrainHeight(x, z);
    Object.assign(cam, { x, z, yaw: yaw || 0, pitch: pitch || 0, y: Math.max(f, 0) + (isNaN(y) ? 1.7 : y) });
  }
  game.gun.visible = q.get('gun') !== '0';
  if (q.has('boom')) { const d = game.drones[+q.get('boom')]; d.alive = false; d.explode = +(q.get('boomt') || 0.35); }
  if (q.get('core') === '0') game.coreOn = false;
  if (q.get('fire') === '1') {
    Object.assign(game.player, cam);
    game.gun.recoil = 0.6; game.gun.flash = 0.8; game.tracer.fade = 0.9;
    const fw = [-Math.sin(cam.yaw) * Math.cos(cam.pitch), Math.sin(cam.pitch), -Math.cos(cam.yaw) * Math.cos(cam.pitch)];
    const r = [Math.cos(cam.yaw), 0, -Math.sin(cam.yaw)];
    game.tracer.a = [cam.x + fw[0] * 0.45 + r[0] * 0.14, cam.y + fw[1] * 0.45 - 0.13, cam.z + fw[2] * 0.45 + r[2] * 0.14];
    game.tracer.b = [cam.x + fw[0] * 25, cam.y + fw[1] * 25, cam.z + fw[2] * 25];
    game.bolts.push({ pos: [cam.x + fw[0] * 8 + 1.5, cam.y - 0.2, cam.z + fw[2] * 8] });
  }
  const light = frameLighting(hour, cam.y);
  const indoor = isIndoor(cam.x, cam.z) ? 1 : 0;
  const exposure = (q.has('exp') ? +q.get('exp') : 1) * light.autoExp * (1 + 1.2 * indoor);
  const uniforms = frameUniforms({
    w, h, time: q.has('time') ? +q.get('time') : 2.0, cam, fovY: (70 * Math.PI) / 180, light, exposure, game,
    sunVis: sunVisibility(cam.x, cam.y, cam.z, light.sun), indoor,
  });
  return { vert: VERT, frag: FRAG, w, h, uniforms, out };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [, , customQuery, customName] = process.argv;
  const views = customQuery ? { [customName || 'custom']: customQuery } : PRESETS;
  await mkdir('shots', { recursive: true });
  const py = spawn('python3', [new URL('./glshot.py', import.meta.url).pathname], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: py.stdout });
  const it = lines[Symbol.asyncIterator]();
  let failed = false;
  for (const [name, query] of Object.entries(views)) {
    const t0 = Date.now();
    py.stdin.write(JSON.stringify(shotJob(query, `shots/${name}.png`)) + '\n');
    const res = JSON.parse((await it.next()).value);
    if (!res.ok) { console.log(`✗ ${name}:\n${res.error}`); failed = true; break; }
    console.log(`✓ shots/${name}.png  (${((Date.now() - t0) / 1000).toFixed(1)}s)  ${query}`);
  }
  py.stdin.end();
  process.exit(failed ? 1 : 0);
}
