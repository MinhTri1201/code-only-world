// Saltglass Key: page setup, input, game loop and drawing.
import { VERT, FRAG } from './shader.js';
import { UNIFORM_TYPES, frameUniforms } from './view.js';
import { createGame, updateGame, objective } from './game.js';
import { floorAt, terrainHeight, sunVisibility, isIndoor } from './world.js';
import { frameLighting } from '../atmosphere.js';
import { Controls } from '../controls.js';

const params = new URLSearchParams(location.search);
const SHOT = params.has('shot');
const $ = (id) => document.getElementById(id);
const canvas = $('view');

function fail(msg) {
  $('error').textContent = msg;
  $('error').hidden = false;
  $('overlay').hidden = true;
  console.error(msg);
  window.__error = msg;
}

const gl = canvas.getContext('webgl2', { antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: SHOT });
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
const LOC = {};
for (const n of Object.keys(UNIFORM_TYPES)) LOC[n] = gl.getUniformLocation(prog, n);
function setUniform(n, v) {
  const l = LOC[n];
  if (l === null) return;
  switch (UNIFORM_TYPES[n]) {
    case '1f': gl.uniform1f(l, v); break;
    case '2f': gl.uniform2fv(l, v); break;
    case '3f': gl.uniform3fv(l, v); break;
    case '4f': gl.uniform4fv(l, v); break;
    case '4fv': gl.uniform4fv(l, v); break;
    case 'm3': gl.uniformMatrix3fv(l, false, v); break;
  }
}

// ---------------------------------------------------------------- state ----
let game = createGame();
let hour = params.has('t') ? +params.get('t') : 16.3;
let exposureMul = params.has('exp') ? +params.get('exp') : 1;
let scale = params.has('q') ? +params.get('q') : 0.6;
const adaptive = !params.has('q') && !SHOT;
let showHud = !SHOT;
let indoorK = 0;
const fovY = (70 * Math.PI) / 180;

function applyCam(g) {
  if (!params.has('cam')) return;
  const [x, y, z, yaw, pitch] = params.get('cam').split(',').map(Number);
  const f = floorAt(x, z) ?? terrainHeight(x, z);
  Object.assign(g.player, { x, z, yaw: yaw || 0, pitch: pitch || 0, y: Math.max(f, 0) + (isNaN(y) ? 1.7 : y) });
  if (SHOT) g.player.fly = true;
}
applyCam(game);
game.gun.visible = params.get('gun') !== '0';

const controls = new Controls(canvas);
let mouseDown = false;
addEventListener('mousedown', (e) => { if (controls.locked && e.button === 0) mouseDown = true; });
addEventListener('mouseup', (e) => { if (e.button === 0) mouseDown = false; });
let touchFire = false;
const fireBtn = $('fire');
fireBtn.addEventListener('touchstart', (e) => { e.preventDefault(); e.stopPropagation(); touchFire = true; }, { passive: false });
fireBtn.addEventListener('touchend', (e) => { e.preventDefault(); touchFire = false; }, { passive: false });
const useBtn = $('use');
let touchUse = false;
useBtn.addEventListener('touchstart', (e) => { e.preventDefault(); e.stopPropagation(); touchUse = true; }, { passive: false });
useBtn.addEventListener('touchend', (e) => { e.preventDefault(); touchUse = false; }, { passive: false });

function update(dt) {
  const c = controls, p = game.player;
  if (game.state !== 'dead') {
    p.yaw -= c.look.dx * 0.0022;
    p.pitch = Math.max(-1.5, Math.min(1.5, p.pitch - c.look.dy * 0.0022));
  }
  if (c.wasPressed('KeyF')) { p.fly = !p.fly; p.vy = 0; }
  if (c.wasPressed('KeyH')) showHud = !showHud;
  if (c.wasPressed('KeyR')) { game = createGame(); game.gun.visible = params.get('gun') !== '0'; }
  if (c.down('BracketLeft')) hour -= dt * 2;
  if (c.down('BracketRight')) hour += dt * 2;
  hour = ((hour % 24) + 24) % 24;
  const inp = {
    mx: (c.down('KeyD') ? 1 : 0) - (c.down('KeyA') ? 1 : 0) + c.move.x,
    mz: (c.down('KeyW') || c.down('ArrowUp') ? 1 : 0) - (c.down('KeyS') || c.down('ArrowDown') ? 1 : 0) + c.move.y,
    run: c.down('ShiftLeft') || c.down('ShiftRight'),
    jump: c.wasPressed('Space') || (c.down('Space') && !p.fly),
    up: c.down('Space') ? 1 : 0, down: c.down('KeyC') ? 1 : 0,
    fire: mouseDown || touchFire, use: c.down('KeyE') || touchUse,
  };
  updateGame(game, inp, dt);
  c.endFrame();
}

// --------------------------------------------------------------- render ----
let light = null, lightKey = '';
function render(time) {
  const w = Math.max(1, Math.round(canvas.clientWidth * scale));
  const h = Math.max(1, Math.round(canvas.clientHeight * scale));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  gl.viewport(0, 0, w, h);
  const p = game.player;
  const key = hour.toFixed(3) + '|' + Math.round(p.y);
  if (key !== lightKey) { light = frameLighting(hour, p.y); lightKey = key; }
  const u = frameUniforms({
    w, h, time, cam: p, fovY, light, game, indoor: indoorK,
    exposure: exposureMul * light.autoExp * (1 + 1.2 * indoorK),
    sunVis: sunVisibility(p.x, p.y, p.z, light.sun),
  });
  for (const n in u) setUniform(n, u[n]);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

// ------------------------------------------------------------------ HUD ----
function hud(fps) {
  const p = game.player;
  $('hud').hidden = !showHud;
  if (showHud) {
    $('hud').textContent = `${fps.toFixed(0)} fps · ${canvas.width}×${canvas.height} (${Math.round(scale * 100)}%)\n`
      + `x ${p.x.toFixed(0)}  y ${p.y.toFixed(1)}  z ${p.z.toFixed(0)}${p.fly ? ' · fly' : ''}`;
  }
  const playing = !SHOT;
  $('game-ui').hidden = !playing;
  if (!playing) return;
  $('objective').textContent = objective(game);
  $('health-fill').style.width = `${p.hp}%`;
  $('health-fill').style.background = p.hp > 35 ? '#9fe3ff' : '#ff6a4a';
  $('prompt').textContent = game.prompt;
  $('prompt').hidden = !game.prompt;
  $('progress').hidden = game.shutdown <= 0;
  $('progress-fill').style.width = `${game.shutdown * 100}%`;
  $('hurt').style.opacity = Math.min(0.85, game.hurt * 0.7 + (p.hp < 35 && game.state === 'play' ? 0.25 : 0)).toFixed(2);
  $('hitmarker').style.opacity = game.hitMarker.toFixed(2);
  $('end').hidden = game.state === 'play';
  if (game.state === 'won') $('end').innerHTML = '<b>Core offline</b><br>The Meridian Array falls silent. The storm will break by morning.<br><small>Press R to play again</small>';
  if (game.state === 'dead') $('end').innerHTML = '<b>You were downed</b><br>The Shrikes hold the station.<br><small>Press R to try again</small>';
}

// ----------------------------------------------------------------- loop ----
let last = performance.now(), fpsAvg = 60, adaptTimer = 0, frames = 0;
function frame(now) {
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  fpsAvg += (1 / Math.max(dt, 1e-3) - fpsAvg) * 0.05;
  const active = controls.locked || controls.touchActive;
  if (!SHOT && active) update(dt);
  else controls.endFrame();
  indoorK += ((isIndoor(game.player.x, game.player.z) ? 1 : 0) - indoorK) * Math.min(1, dt * (SHOT ? 100 : 1.5));
  if (SHOT) indoorK = isIndoor(game.player.x, game.player.z) ? 1 : 0;
  render(SHOT ? 2 : now / 1000);
  if (adaptive && (adaptTimer += dt) > 0.75) {
    adaptTimer = 0;
    if (fpsAvg < 45) scale = Math.max(0.3, scale - 0.05);
    else if (fpsAvg > 58) scale = Math.min(1.0, scale + 0.05);
  }
  hud(fpsAvg);
  $('overlay').hidden = SHOT || active;
  $('fire').hidden = $('use').hidden = !controls.touchActive;
  frames++;
  if (SHOT && frames === 3) { gl.finish(); window.__ready = true; return; }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
window.__game = () => game;
