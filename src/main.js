import { WORLD } from './config.js';
import { VERT, FRAG } from './shaders.js';
import { terrainHeight, findSpawn } from './terrain.js';
import { sunDirection, sunIrradiance, skyAmbient } from './atmosphere.js';
import { Controls } from './controls.js';

const params = new URLSearchParams(location.search);
const SHOT = params.has('shot'); // deterministic single view for screenshots

const canvas = document.getElementById('view');
const hud = document.getElementById('hud');
const overlay = document.getElementById('overlay');
const errorBox = document.getElementById('error');

function fail(msg) {
  errorBox.textContent = msg;
  errorBox.hidden = false;
  overlay.hidden = true;
  console.error(msg);
  window.__error = msg;
}

const gl = canvas.getContext('webgl2', {
  antialias: false,
  powerPreference: 'high-performance',
  preserveDrawingBuffer: SHOT,
});
if (!gl) throw fail('WebGL2 is not available in this browser.');

function compile(type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s);
    const lines = src.split('\n').map((l, i) => `${String(i + 1).padStart(4)}| ${l}`);
    const m = /0:(\d+)/.exec(log);
    const at = m ? lines.slice(Math.max(0, m[1] - 4), +m[1] + 2).join('\n') : '';
    throw fail(`Shader compile error:\n${log}\n${at}`);
  }
  return s;
}
const prog = gl.createProgram();
gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
gl.linkProgram(prog);
if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw fail(gl.getProgramInfoLog(prog));
gl.useProgram(prog);
gl.bindVertexArray(gl.createVertexArray());

const U = {};
for (const n of ['uRes', 'uTime', 'uCamPos', 'uCamRot', 'uTanHalfFov', 'uSunDir', 'uSunE', 'uSkyAmb', 'uExposure'])
  U[n] = gl.getUniformLocation(prog, n);

// ---------------------------------------------------------------- state ----
const spawn = findSpawn(0, 0);
const player = {
  x: spawn.x, z: spawn.z,
  y: terrainHeight(spawn.x, spawn.z) + WORLD.eyeHeight,
  yaw: 0.6, pitch: 0.05, vy: 0, onGround: true, fly: false,
};
let timeOfDay = params.has('t') ? +params.get('t') : 16.5;
let timeLapse = false;
let exposure = params.has('exp') ? +params.get('exp') : 1.0;
let scale = params.has('q') ? +params.get('q') : 0.6; // render resolution scale
const adaptive = !params.has('q') && !SHOT;
let showHud = !SHOT;

// ?cam=x,y,z,yaw,pitch  (y is height above ground)
if (params.has('cam')) {
  const [x, y, z, yaw, pitch] = params.get('cam').split(',').map(Number);
  Object.assign(player, { x, z, yaw: yaw || 0, pitch: pitch || 0, fly: true });
  player.y = Math.max(terrainHeight(x, z), WORLD.waterLevel) + (isNaN(y) ? WORLD.eyeHeight : y);
}

const controls = new Controls(canvas);
const fovY = (65 * Math.PI) / 180;

// -------------------------------------------------------------- physics ----
function groundEye(x, z) {
  return Math.max(terrainHeight(x, z), WORLD.waterLevel - 1.3) + WORLD.eyeHeight;
}

function update(dt) {
  const c = controls;
  const sens = 0.0022;
  player.yaw -= c.look.dx * sens;
  player.pitch = Math.max(-1.5, Math.min(1.5, player.pitch - c.look.dy * sens));

  if (c.wasPressed('KeyF')) { player.fly = !player.fly; player.vy = 0; }
  if (c.wasPressed('KeyT')) timeLapse = !timeLapse;
  if (c.wasPressed('KeyH')) showHud = !showHud;
  if (c.down('BracketLeft')) timeOfDay -= dt * 2;
  if (c.down('BracketRight')) timeOfDay += dt * 2;
  if (c.down('Minus')) exposure *= 1 - dt;
  if (c.down('Equal')) exposure *= 1 + dt;
  if (timeLapse) timeOfDay += dt * 0.4;
  timeOfDay = ((timeOfDay % 24) + 24) % 24;

  let mx = (c.down('KeyD') ? 1 : 0) - (c.down('KeyA') ? 1 : 0) + c.move.x;
  let mz = (c.down('KeyW') || c.down('ArrowUp') ? 1 : 0) - (c.down('KeyS') || c.down('ArrowDown') ? 1 : 0) + c.move.y;
  const len = Math.hypot(mx, mz);
  if (len > 1) { mx /= len; mz /= len; }
  const run = c.down('ShiftLeft') || c.down('ShiftRight');
  const sy = Math.sin(player.yaw), cy = Math.cos(player.yaw);

  if (player.fly) {
    const speed = run ? 250 : 40;
    const cp = Math.cos(player.pitch), sp = Math.sin(player.pitch);
    player.x += (-sy * cp * mz + cy * mx) * speed * dt;
    player.z += (-cy * cp * mz - sy * mx) * speed * dt;
    player.y += sp * mz * speed * dt;
    if (c.down('Space')) player.y += speed * dt;
    if (c.down('KeyC')) player.y -= speed * dt;
    player.y = Math.max(player.y, groundEye(player.x, player.z));
  } else {
    const speed = run ? 14 : 5;
    player.x += (-sy * mz + cy * mx) * speed * dt;
    player.z += (-cy * mz - sy * mx) * speed * dt;
    if (player.onGround && (c.wasPressed('Space') || c.down('Space'))) { player.vy = 7; player.onGround = false; }
    player.vy -= 20 * dt;
    player.y += player.vy * dt;
    const g = groundEye(player.x, player.z);
    if (player.y <= g) { player.y = g; player.vy = 0; player.onGround = true; }
  }
  c.endFrame();
}

// --------------------------------------------------------------- render ----
let cachedSun = null;
function render(time) {
  const w = Math.max(1, Math.round(canvas.clientWidth * scale));
  const h = Math.max(1, Math.round(canvas.clientHeight * scale));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  gl.viewport(0, 0, w, h);

  // Sun light + sky ambient change slowly: recompute only when the time moves.
  const key = timeOfDay.toFixed(3) + '|' + Math.round(player.y);
  if (!cachedSun || cachedSun.key !== key) {
    const sun = sunDirection(timeOfDay);
    const sunE = sunIrradiance(player.y, sun), amb = skyAmbient(player.y, sun);
    // Auto exposure, like an eye/camera: brighter scene -> shorter exposure.
    const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    const sceneLum = (lum(sunE) * Math.max(sun[1], 0)) / Math.PI + lum(amb);
    const autoExp = Math.min(25, 0.8 * Math.pow(1.8 / Math.max(sceneLum, 1e-4), 0.6));
    cachedSun = { key, sun, sunE, amb, autoExp };
  }

  const cp = Math.cos(player.pitch), sp = Math.sin(player.pitch);
  const sy = Math.sin(player.yaw), cy = Math.cos(player.yaw);
  const fwd = [-sy * cp, sp, -cy * cp];
  const right = [cy, 0, -sy];
  const up = [
    right[1] * fwd[2] - right[2] * fwd[1],
    right[2] * fwd[0] - right[0] * fwd[2],
    right[0] * fwd[1] - right[1] * fwd[0],
  ];
  const back = fwd.map((v) => -v);

  gl.uniform2f(U.uRes, w, h);
  gl.uniform1f(U.uTime, time);
  gl.uniform3f(U.uCamPos, player.x, player.y, player.z);
  gl.uniformMatrix3fv(U.uCamRot, false, [...right, ...up, ...back]);
  gl.uniform1f(U.uTanHalfFov, Math.tan(fovY / 2));
  gl.uniform3fv(U.uSunDir, cachedSun.sun);
  gl.uniform3fv(U.uSunE, cachedSun.sunE);
  gl.uniform3fv(U.uSkyAmb, cachedSun.amb);
  gl.uniform1f(U.uExposure, exposure * cachedSun.autoExp);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

// ----------------------------------------------------------------- loop ----
let last = performance.now();
let fpsAvg = 60, adaptTimer = 0, frames = 0;

function frame(now) {
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  fpsAvg += (1 / Math.max(dt, 1e-3) - fpsAvg) * 0.05;

  if (!SHOT) update(dt);
  render(SHOT ? 0 : now / 1000);

  if (adaptive && (adaptTimer += dt) > 0.75) {
    adaptTimer = 0;
    if (fpsAvg < 45) scale = Math.max(0.3, scale - 0.05);
    else if (fpsAvg > 58) scale = Math.min(1.0, scale + 0.05);
  }

  if (showHud) {
    const hh = Math.floor(timeOfDay), mm = Math.floor((timeOfDay % 1) * 60);
    hud.hidden = false;
    hud.textContent =
      `${fpsAvg.toFixed(0)} fps · ${canvas.width}×${canvas.height} (${Math.round(scale * 100)}%)\n` +
      `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}${timeLapse ? ' ▶' : ''} · ${player.fly ? 'fly' : 'walk'}\n` +
      `x ${player.x.toFixed(0)}  y ${player.y.toFixed(1)}  z ${player.z.toFixed(0)}`;
  } else hud.hidden = true;

  overlay.hidden = SHOT || controls.locked || controls.touchActive;

  frames++;
  if (SHOT && frames === 3) {
    gl.finish();
    window.__ready = true; // screenshot tool waits for this
    return;
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// Handy in the browser console: __world.player, __world.setTime(7)
window.__world = { player, terrainHeight, setTime: (t) => (timeOfDay = t) };
