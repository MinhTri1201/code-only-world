// JS mirror of the island terrain in shader.js (walking, collision, AI),
// plus the station's walkable floor plan. If terrain() in the shader
// changes, change it here too.

import { ISLAND, STATION } from './config.js';

const f = Math.fround;
const ss = (a, b, x) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };
const mix = (a, b, t) => a + (b - a) * t;

// Integer lattice hash, same bits as hash12() in shader.js.
function hash12(px, py) {
  const qx = (px + 32768) >>> 0, qy = (py + 32768) >>> 0;
  let h = (Math.imul(qx, 1597334677) ^ Math.imul(qy, 3812015801 | 0)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 2246822519 | 0) >>> 0;
  h = (h ^ (h >>> 13)) >>> 0;
  return (h >>> 8) * (2 / 16777216) - 1;
}

// Value noise with analytic derivatives: [value, d/dx, d/dy] (as noised()).
export function noised(x, y) {
  const px = Math.floor(x), py = Math.floor(y);
  const wx = f(x - px), wy = f(y - py);
  const ux = wx * wx * wx * (wx * (wx * 6 - 15) + 10);
  const uy = wy * wy * wy * (wy * (wy * 6 - 15) + 10);
  const dux = 30 * wx * wx * (wx * (wx - 2) + 1);
  const duy = 30 * wy * wy * (wy * (wy - 2) + 1);
  const a = hash12(px, py), b = hash12(px + 1, py);
  const c = hash12(px, py + 1), d = hash12(px + 1, py + 1);
  const k0 = a, k1 = b - a, k2 = c - a, k4 = a - b - c + d;
  return [k0 + k1 * ux + k2 * uy + k4 * ux * uy, dux * (k1 + k4 * uy), duy * (k2 + k4 * ux)];
}

export const FL = ISLAND.padH;          // station floor height
export const HALL_Z = ISLAND.hallZ;

export function pathX(z) {
  return (28 * Math.sin(z * 0.012 + 1.3) + 11 * Math.sin(z * 0.033 + 0.4)) * ss(-112, -60, z);
}
export function padMask(x, z) {
  return (1 - ss(16, 28, Math.abs(x))) * (1 - ss(18, 30, Math.abs(z + 112)));
}

export function terrainHeight(x, z, octaves = 9) {
  // (the GPU works in 32-bit floats: round like it where small errors grow)
  x = f(x); z = f(z);
  const w = f(f(0.13) * noised(f(f(x * f(0.0045)) + f(3.1)), f(f(z * f(0.0045)) + f(7.7)))[0]
          + f(0.06) * noised(f(f(x * f(0.013)) + f(1.3)), f(f(z * f(0.013)) + f(2.9)))[0]);
  const r0 = f(Math.hypot(f(x / ISLAND.radius[0]), f(z / ISLAND.radius[1])));
  let shore = 1;
  if (r0 > 0.75) {
    const land = f(1 - f(r0 + w));
    const north = ss(0, -250, z);
    shore = ss(-mix(0.30, 0.10, north), mix(0.06, 0.02, north), land);
  }
  const pad = padMask(x, z);
  const rise = mix(2.2 + 24 * ss(240, -90, z), ISLAND.padH, pad);
  const zc = -128 + 9 * noised(f(x * 0.012), 4)[0] * ss(12, 45, Math.abs(x));
  const ridge = 1 - ss(150, 260, Math.abs(x));
  const cliff = 42 * ss(zc, zc - 20, z) * ridge;
  let px = f(x * 0.011), py = f(z * 0.011);
  let a = 0, b = 1, dx = 0, dy = 0;
  for (let i = 0; i < octaves; i++) {
    const n = noised(px, py);
    dx += n[1]; dy += n[2];
    a += (b * n[0]) / (1 + dx * dx + dy * dy);
    b *= 0.5;
    const nx = f(2 * f(0.8 * px + 0.6 * py));
    const ny = f(2 * f(-0.6 * px + 0.8 * py));
    px = nx; py = ny;
  }
  const detAmp = mix(0.8, 9, ss(2.5, 14, rise + cliff)) * (1 - pad);
  const hl = rise + cliff + detAmp * a;
  if (shore >= 1) return hl;
  const sea = -26 + 5 * noised(f(x * 0.006), f(z * 0.006))[0];
  return mix(sea, hl, shore);
}

// ---------------------------------------------------------------- station ----
// Inside the station box the floor is flat (FL); walls come from this plan.
export function inStationBox(x, z) {
  return Math.abs(x) < STATION.max[0] && z < STATION.doorZ && z > STATION.min[2];
}
export function inCorridor(x, z, m = 0.35) {
  return Math.abs(x) < 1.98 - m && z < -121 && z > -171.5;
}
export function inHall(x, z, m = 0.35) {
  const dx = x, dz = z - HALL_Z;
  const r = Math.hypot(dx, dz);
  if (r > 15 - m || r < 2.4 + m) return false;
  // 8 pillars at r = 13.4, between the lamp sectors
  const sector = (Math.PI * 2) / 8;
  let a = Math.atan2(dz, dx) + Math.PI / 8;
  a = ((a + sector / 2) % sector + sector) % sector - sector / 2;
  const qx = r * Math.cos(a) - 13.4, qy = r * Math.sin(a);
  if (Math.abs(qx) < 0.45 + m && Math.abs(qy) < 0.45 + m) return false;
  // console in front of the core
  if (Math.abs(x) < 0.65 + m && Math.abs(z - (HALL_Z + 4.8)) < 0.3 + m) return false;
  return true;
}
export function inStation(x, z, m = 0.35) { return inCorridor(x, z, m) || inHall(x, z, m); }

// Ground (feet) height under x, z, or null if you can't stand there.
export function floorAt(x, z) {
  if (inStationBox(x, z)) return inStation(x, z) ? FL : null;
  return terrainHeight(x, z);
}

// Is the point inside solid ground/walls? (for shots, bolts, drones)
export function solidAt(x, y, z) {
  if (inStationBox(x, z) && y < STATION.max[1]) {
    if (!inStation(x, z, 0)) return y > FL - 50; // rock or wall
    if (y < FL) return true;
    if (inCorridor(x, z, 0)) return y > FL + 4.4;
    const r = Math.hypot(x, z - HALL_Z);
    return y > FL + 10 + 3 * (1 - (r / 15) ** 2);
  }
  // the bunker block in front of the cliff
  if (Math.abs(x) < 14.3 && z > -140 && z < STATION.doorZ + 0.5 && y < FL + 10.1 && y > FL - 1 && !inCorridor(x, z, 0)) return true;
  return y < terrainHeight(x, z, 6);
}

// Line of sight / hit test by stepping along a segment.
export function rayWorld(o, d, maxT, step = 0.4) {
  for (let t = step; t < maxT; t += step) {
    if (solidAt(o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t)) return t;
    if (t > 30) step = Math.min(step * 1.04, 2.0);
  }
  return -1;
}

// 0..1: how much direct sun reaches a point (terrain only; for the gun's lighting)
export function sunVisibility(x, y, z, sun) {
  if (sun[1] <= 0) return 0;
  if (inStationBox(x, z)) return 0;
  let res = 1;
  for (let t = 1; t < 400; t *= 1.25) {
    const px = x + sun[0] * t, py = y + sun[1] * t, pz = z + sun[2] * t;
    if (py > ISLAND.maxH) break;
    const h = py - terrainHeight(px, pz, 5);
    res = Math.min(res, (8 * h) / t);
    if (res < 0) return 0;
  }
  return Math.max(0, Math.min(1, res));
}

export function isIndoor(x, z) { return inStationBox(x, z) && z < -124; }
