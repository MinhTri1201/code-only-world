// Game rules for Saltglass Key: the player, the Shrike drones, shots and
// energy bolts, the core. No DOM here (the headless renderer imports it).

import { ISLAND, MAX_BOLTS } from './config.js';
import { terrainHeight, floorAt, solidAt, rayWorld, pathX, inStation, isIndoor, FL, HALL_Z } from './world.js';

const EYE = ISLAND.eye;
const CONSOLE = [0, HALL_Z + 5.6];   // where you stand to use the console

// Where the six Shrikes wait. Three guard the trail, one the door, two the hall.
function droneHomes() {
  const out = [];
  for (const [x, z] of [[pathX(170) + 12, 170], [pathX(60) - 14, 60], [pathX(-40) + 13, -40]])
    out.push({ pos: [x, terrainHeight(x, z) + 4.5, z], indoor: false });
  out.push({ pos: [7, FL + 4.0, -104], indoor: false });
  out.push({ pos: [9, FL + 3.2, HALL_Z - 5], indoor: true });
  out.push({ pos: [-8, FL + 3.5, HALL_Z + 3], indoor: true });
  return out;
}

export function spawnPoint() {
  const z = 300, x = pathX(z) + 3;
  return { x, z, y: terrainHeight(x, z) + EYE, yaw: 0.25, pitch: 0.02 };
}

export function createGame() {
  const s = spawnPoint();
  return {
    player: { x: s.x, y: s.y, z: s.z, yaw: s.yaw, pitch: s.pitch, vy: 0, onGround: true, fly: false, hp: 100 },
    drones: droneHomes().map((h, i) => ({
      home: h.pos.slice(), pos: h.pos.slice(), indoor: h.indoor, alive: true, hp: 100,
      yaw: 0, tilt: 0, flash: 0, explode: 0, alert: false, cool: 0.8 + i * 0.2, phase: i * 1.7,
    })),
    bolts: [],
    tracer: { a: [0, -1000, 0], b: [0, -1000, 0], fade: 0 },
    gun: { visible: true, recoil: 0, flash: 0, bob: 0, cool: 0 },
    coreOn: true,
    state: 'play',        // 'play' | 'dead' | 'won'
    shutdown: 0,          // 0..1 while holding E at the console
    hurt: 0,              // red screen flash
    hitMarker: 0,
    lastHit: -10,
    time: 0,
    prompt: '',
  };
}

const ss = (a, b, x) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };
const dist3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export function eyeForward(p) {
  const cp = Math.cos(p.pitch);
  return [-Math.sin(p.yaw) * cp, Math.sin(p.pitch), -Math.cos(p.yaw) * cp];
}

// ------------------------------------------------------------- player ----
function movePlayer(g, inp, dt) {
  const p = g.player;
  let mx = inp.mx, mz = inp.mz;
  const len = Math.hypot(mx, mz);
  if (len > 1) { mx /= len; mz /= len; }
  const sy = Math.sin(p.yaw), cy = Math.cos(p.yaw);
  if (p.fly) {
    const sp = inp.run ? 120 : 30, cp = Math.cos(p.pitch);
    p.x += (-sy * cp * mz + cy * mx) * sp * dt;
    p.z += (-cy * cp * mz - sy * mx) * sp * dt;
    p.y += Math.sin(p.pitch) * mz * sp * dt + (inp.up - inp.down) * sp * dt;
    const f = floorAt(p.x, p.z);
    if (f !== null) p.y = Math.max(p.y, f + EYE);
    return Math.hypot(mx, mz);
  }
  const speed = inp.run ? 9 : 4.5;
  const dx = (-sy * mz + cy * mx) * speed * dt, dz = (-cy * mz - sy * mx) * speed * dt;
  const feet = p.y - EYE;
  const ok = (x, z) => {
    const f = floorAt(x, z);
    if (f === null) return false;
    if (f < ISLAND.water - 1.2) return false;               // don't swim away
    const step = Math.hypot(x - p.x, z - p.z);
    return f - feet < 0.45 + step * 1.1 || f < feet;        // too steep to climb
  };
  if (ok(p.x + dx, p.z + dz)) { p.x += dx; p.z += dz; }
  else if (ok(p.x + dx, p.z)) p.x += dx;
  else if (ok(p.x, p.z + dz)) p.z += dz;
  if (p.onGround && inp.jump) { p.vy = 6; p.onGround = false; }
  p.vy -= 20 * dt;
  p.y += p.vy * dt;
  const f = floorAt(p.x, p.z) ?? feet;
  const ground = Math.max(f, ISLAND.water - 1.3) + EYE;
  if (p.y <= ground) { p.y = ground; p.vy = 0; p.onGround = true; }
  return p.onGround ? Math.min(Math.hypot(mx, mz), 1) * (inp.run ? 1.6 : 1) : 0;
}

// --------------------------------------------------------------- shoot ----
function shoot(g) {
  const p = g.player;
  const o = [p.x, p.y, p.z];
  const d = eyeForward(p);
  // tiny spread
  d[0] += (Math.random() - 0.5) * 0.006; d[1] += (Math.random() - 0.5) * 0.006; d[2] += (Math.random() - 0.5) * 0.006;
  const n = Math.hypot(...d); d[0] /= n; d[1] /= n; d[2] /= n;
  let best = 200, hitDrone = null;
  const tw = rayWorld(o, d, 200);
  if (tw > 0) best = tw;
  for (const dr of g.drones) {
    if (!dr.alive) continue;
    const oc = [o[0] - dr.pos[0], o[1] - dr.pos[1], o[2] - dr.pos[2]];
    const b = oc[0] * d[0] + oc[1] * d[1] + oc[2] * d[2];
    const c = oc[0] ** 2 + oc[1] ** 2 + oc[2] ** 2 - 0.7 * 0.7;
    const h = b * b - c;
    if (h < 0) continue;
    const t = -b - Math.sqrt(h);
    if (t > 0 && t < best) { best = t; hitDrone = dr; }
  }
  // the beam starts at the gun's muzzle (lower right of the view)
  const right = [Math.cos(p.yaw), 0, -Math.sin(p.yaw)];
  g.tracer.a = [o[0] + d[0] * 0.45 + right[0] * 0.14, o[1] + d[1] * 0.45 - 0.13, o[2] + d[2] * 0.45 + right[2] * 0.14];
  g.tracer.b = [o[0] + d[0] * best, o[1] + d[1] * best, o[2] + d[2] * best];
  g.tracer.fade = 1;
  g.gun.recoil = 1;
  g.gun.flash = 1;
  if (hitDrone) {
    hitDrone.hp -= 20;
    hitDrone.flash = 1;
    hitDrone.alert = true;
    g.hitMarker = 1;
    if (hitDrone.hp <= 0) { hitDrone.alive = false; hitDrone.explode = 0.001; }
  }
}

// ------------------------------------------------------------- drones ----
function updateDrones(g, dt) {
  const p = g.player;
  const eye = [p.x, p.y - 0.3, p.z];
  const playerIn = isIndoor(p.x, p.z);
  for (const d of g.drones) {
    d.flash = Math.max(0, d.flash - dt * 6);
    if (!d.alive) {
      if (d.explode > 0) { d.explode += dt * 1.4; d.pos[1] -= dt * 2; if (d.explode >= 1) d.explode = 0; }
      continue;
    }
    d.phase += dt;
    const toP = [eye[0] - d.pos[0], eye[1] - d.pos[1], eye[2] - d.pos[2]];
    const dist = Math.hypot(...toP);
    const sameSide = d.indoor === playerIn || (d.indoor && p.z < -118 && Math.abs(p.x) < 4);
    if (!d.alert && sameSide && dist < (d.indoor ? 40 : 55)) {
      const dir = toP.map((v) => v / dist);
      if (rayWorld(d.pos, dir, dist - 0.5, 0.8) < 0) d.alert = true;
    }
    if (g.state !== 'play') d.alert = false;
    // face the player when alert, otherwise drift around home
    let target;
    if (d.alert) {
      const want = d.indoor ? 9 : 13;
      const ang = Math.atan2(-toP[0], -toP[2]) + Math.sin(d.phase * 0.7) * 0.9;
      target = [p.x + Math.sin(ang) * want, 0, p.z + Math.cos(ang) * want];
      const yaw = Math.atan2(-toP[0], -toP[2]);
      let dy = yaw - d.yaw;
      dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      d.yaw += dy * Math.min(1, dt * 5);
    } else {
      target = [d.home[0] + Math.sin(d.phase * 0.4) * 4, 0, d.home[2] + Math.cos(d.phase * 0.3) * 4];
      d.yaw += dt * 0.4;
    }
    // hover height above the ground (inside: fixed, under the ceiling)
    const fl = d.indoor ? FL : terrainHeight(target[0], target[2], 6);
    target[1] = d.indoor ? FL + 3.2 + Math.sin(d.phase * 1.3) * 0.5 : Math.max(fl, ISLAND.water) + 4 + Math.sin(d.phase * 1.1) * 0.8;
    const mv = [target[0] - d.pos[0], target[1] - d.pos[1], target[2] - d.pos[2]];
    const ml = Math.hypot(...mv);
    const sp = Math.min(ml, (d.alert ? 6 : 2) * dt);
    if (ml > 1e-3) {
      const nx = d.pos[0] + (mv[0] / ml) * sp, ny = d.pos[1] + (mv[1] / ml) * sp, nz = d.pos[2] + (mv[2] / ml) * sp;
      const okPos = d.indoor ? inStation(nx, nz, 1.0) : !solidAt(nx, ny - 1.2, nz) && !isIndoor(nx, nz);
      if (okPos) { d.pos[0] = nx; d.pos[2] = nz; }
      d.pos[1] = ny;
      d.tilt = Math.max(-0.35, Math.min(0.35, (mv[0] * Math.cos(d.yaw) - mv[2] * Math.sin(d.yaw)) / Math.max(ml, 1) * 0.4));
    }
    // shoot energy bolts
    if (d.alert && g.state === 'play') {
      d.cool -= dt;
      if (d.cool <= 0 && dist < 60 && g.bolts.length < MAX_BOLTS) {
        d.cool = 0.9 + Math.random() * 0.9;
        const lead = 0.35;
        const sp = 0.6 + dist * 0.03;
        const aim = [toP[0] + (Math.random() - 0.5) * sp, toP[1] + (Math.random() - 0.5) * sp * 0.6, toP[2] + (Math.random() - 0.5) * sp];
        const al = Math.hypot(...aim);
        const fwd = [-Math.sin(d.yaw), 0, -Math.cos(d.yaw)];
        g.bolts.push({
          pos: [d.pos[0] + fwd[0] * lead, d.pos[1], d.pos[2] + fwd[2] * lead],
          vel: aim.map((v) => (v / al) * 30), life: 3,
        });
      }
    }
  }
}

function updateBolts(g, dt) {
  const p = g.player;
  const chest = [p.x, p.y - 0.4, p.z];
  g.bolts = g.bolts.filter((b) => {
    const steps = 3;
    for (let i = 0; i < steps; i++) {
      for (let k = 0; k < 3; k++) b.pos[k] += (b.vel[k] * dt) / steps;
      if (g.state === 'play' && dist3(b.pos, chest) < 0.6) {
        p.hp -= 12;
        g.hurt = 1;
        g.lastHit = g.time;
        if (p.hp <= 0) { p.hp = 0; g.state = 'dead'; }
        return false;
      }
      if (solidAt(b.pos[0], b.pos[1], b.pos[2])) return false;
    }
    b.life -= dt;
    return b.life > 0;
  });
}

// ---------------------------------------------------------------- step ----
// inp: { mx, mz, run, jump, up, down, fire, use, dt }
export function updateGame(g, inp, dt) {
  g.time += dt;
  const p = g.player;
  let moving = 0;
  if (g.state !== 'dead') moving = movePlayer(g, inp, dt);
  g.gun.bob += dt * moving * 9;
  g.gun.cool -= dt;
  if (inp.fire && g.state === 'play' && g.gun.cool <= 0) { shoot(g); g.gun.cool = 0.15; }
  g.gun.recoil = Math.max(0, g.gun.recoil - dt * 9);
  g.gun.flash = Math.max(0, g.gun.flash - dt * 22);
  g.tracer.fade = Math.max(0, g.tracer.fade - dt * 9);
  g.hurt = Math.max(0, g.hurt - dt * 2.5);
  // the suit patches itself up when you stay out of fire for a few seconds
  if (g.state === 'play' && g.time - g.lastHit > 4) p.hp = Math.min(100, p.hp + dt * 8);
  g.hitMarker = Math.max(0, g.hitMarker - dt * 5);
  updateDrones(g, dt);
  updateBolts(g, dt);
  // the console
  g.prompt = '';
  if (g.state === 'play' && g.coreOn && Math.hypot(p.x - CONSOLE[0], p.z - CONSOLE[1]) < 2.2) {
    const guards = g.drones.filter((d) => d.indoor && d.alive).length;
    if (guards > 0) g.prompt = 'The hall drones lock the console. Take them down first.';
    else {
      g.prompt = 'Hold E to shut down the core';
      if (inp.use) {
        g.shutdown = Math.min(1, g.shutdown + dt / 2);
        if (g.shutdown >= 1) { g.coreOn = false; g.state = 'won'; g.prompt = ''; }
      } else g.shutdown = Math.max(0, g.shutdown - dt);
    }
  } else g.shutdown = Math.max(0, g.shutdown - dt);
  if (g.state === 'play' && g.coreOn && !g.prompt && isIndoor(p.x, p.z) && p.z < -168) g.prompt = '';
}

export function objective(g) {
  const p = g.player;
  if (g.state === 'won') return 'Core offline. The storm will break by morning.';
  if (g.state === 'dead') return 'You were downed. Press R to try again.';
  const left = g.drones.filter((d) => d.alive).length;
  if (!isIndoor(p.x, p.z)) return `Reach the Meridian Array station at the foot of the north cliffs · Shrikes left: ${left}`;
  return `Shut down the storm core at the console · Shrikes left: ${left}`;
}
