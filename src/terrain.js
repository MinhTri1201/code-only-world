// JS mirror of the GLSL terrain in shaders.js, used for walking / collision.
// Math.fround emulates the GPU's 32-bit floats so heights match the image.
// If you change terrain() in the shader, change it here too.

import { WORLD } from './config.js';

const f = Math.fround;
const fract = (x) => f(x - Math.floor(x));

function hash12(px, py) {
  let x = fract(f(f(px * f(0.3183099)) + f(0.71)));
  let y = fract(f(f(py * f(0.3183099)) + f(0.113)));
  x = f(50 * x);
  y = f(50 * y);
  return f(-1 + f(2 * fract(f(f(x * y) * f(x + y)))));
}

// Value noise with analytic derivatives: returns [value, d/dx, d/dy].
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
  return [
    k0 + k1 * ux + k2 * uy + k4 * ux * uy,
    dux * (k1 + k4 * uy),
    duy * (k2 + k4 * ux),
  ];
}

export function terrainHeight(x, z, octaves = 9) {
  let px = f(x * WORLD.terrainScale), py = f(z * WORLD.terrainScale);
  let a = 0, b = 1, dx = 0, dy = 0;
  for (let i = 0; i < octaves; i++) {
    const n = noised(px, py);
    dx += n[1];
    dy += n[2];
    a += (b * n[0]) / (1 + dx * dx + dy * dy);
    b *= 0.5;
    const nx = f(2 * f(0.8 * px + 0.6 * py));
    const ny = f(2 * f(-0.6 * px + 0.8 * py));
    px = nx;
    py = ny;
  }
  return WORLD.terrainHeight * a;
}

// Find a dry, fairly flat spot near (x, z) to start on.
export function findSpawn(x = 0, z = 0) {
  for (let r = 0; r < 4000; r += 25) {
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      const sx = x + Math.cos(a) * r, sz = z + Math.sin(a) * r;
      const h = terrainHeight(sx, sz);
      const slope = Math.abs(terrainHeight(sx + 2, sz) - h) + Math.abs(terrainHeight(sx, sz + 2) - h);
      if (h > WORLD.waterLevel + 4 && h < 45 && slope < 1.2) return { x: sx, z: sz };
    }
  }
  return { x, z };
}
