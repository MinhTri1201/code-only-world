// JS mirror of the shader's atmosphere, run once per frame on the CPU to get
// the sunlight colour and sky ambient light (the same for every pixel).

import { ATMO, CLOUDS } from './config.js';

const { earthRadius: RE, atmoRadius: RA, betaR, betaM, hR, hM, sunIntensity } = ATMO;

// Numerically stable ray/sphere distances for a point at radius r looking
// along a direction whose cosine with the local "up" is mu.
function distToTop(r, mu) {
  const c = (r - RA) * (r + RA), b = r * mu;
  const sq = Math.sqrt(Math.max(b * b - c, 0));
  return b > 0 ? -c / (b + sq) : sq - b;
}
function distToGround(r, mu) {
  const c = (r - RE) * (r + RE), b = r * mu, disc = b * b - c;
  if (b >= 0 || disc < 0) return -1;
  return c / (-b + Math.sqrt(disc));
}
function heightAt(h0, mu0, s) {
  const r0 = RE + h0, r = Math.sqrt(r0 * r0 + s * s + 2 * r0 * mu0 * s);
  return h0 + (s * s + 2 * r0 * mu0 * s) / (r + r0);
}
function opticalDepth(h, mu, n) {
  const r = RE + h;
  if (distToGround(r, mu) > 0) return null;
  const ds = distToTop(r, mu) / n;
  let odR = 0, odM = 0;
  for (let j = 0; j < n; j++) {
    const hh = heightAt(h, mu, ds * (j + 0.5));
    odR += Math.exp(-hh / hR) * ds;
    odM += Math.exp(-hh / hM) * ds;
  }
  return [odR, odM];
}

// Sunlight arriving at height h (irradiance, RGB).
export function sunIrradiance(h, sun) {
  const od = opticalDepth(Math.max(h, 1), sun[1], 16);
  if (!od) return [0, 0, 0];
  return betaR.map((b) => sunIntensity * Math.exp(-(b * od[0] + betaM * 1.1 * od[1])));
}

// Sky radiance seen from height h looking along dir.
export function skyRadiance(h, dir, sun, nP = 16, nL = 8) {
  h = Math.max(h, 1);
  const r0 = RE + h, mu0 = dir[1];
  let tEnd = distToTop(r0, mu0);
  const tg = distToGround(r0, mu0);
  if (tg > 0) tEnd = Math.min(tEnd, tg);
  const nu = dir[0] * sun[0] + dir[1] * sun[1] + dir[2] * sun[2];
  const g = ATMO.mieG;
  const pR = (3 / (16 * Math.PI)) * (1 + nu * nu);
  const pM = ((3 / (8 * Math.PI)) * ((1 - g * g) * (1 + nu * nu))) /
    ((2 + g * g) * Math.pow(1 + g * g - 2 * g * nu, 1.5));
  let odR = 0, odM = 0;
  const sR = [0, 0, 0], sM = [0, 0, 0];
  for (let i = 0; i < nP; i++) {
    const x = (i + 0.5) / nP;
    const s = tEnd * x * x, ds = (tEnd * 2 * x) / nP; // same spacing as the shader
    const hh = heightAt(h, mu0, s), r = RE + hh;
    const dR = Math.exp(-hh / hR) * ds, dM = Math.exp(-hh / hM) * ds;
    const midR = odR + 0.5 * dR, midM = odM + 0.5 * dM;
    odR += dR; odM += dM;
    const muS = (r0 * sun[1] + s * nu) / r;
    const odL = opticalDepth(hh, muS, nL);
    if (!odL) continue;
    for (let k = 0; k < 3; k++) {
      const att = Math.exp(-(betaR[k] * (midR + odL[0]) + betaM * 1.1 * (midM + odL[1])));
      sR[k] += att * dR;
      sM[k] += att * dM;
    }
  }
  return [0, 1, 2].map((k) => sunIntensity * (sR[k] * betaR[k] * pR + sM[k] * betaM * pM));
}

// Average sky light on an upward-facing surface (cheap hemisphere estimate).
export function skyAmbient(h, sun) {
  const dirs = [[0, 1, 0], [0.7, 0.7, 0], [-0.7, 0.7, 0], [0, 0.7, 0.7], [0, 0.7, -0.7]];
  const acc = [0, 0, 0];
  for (const d of dirs) {
    const c = skyRadiance(h, d, sun, 8, 4);
    for (let k = 0; k < 3; k++) acc[k] += c[k] / dirs.length;
  }
  // A little starlight / moonlight so night is not pure black.
  return acc.map((v, k) => v + [0.0015, 0.002, 0.004][k]);
}

// Sun direction for a time of day in hours (6 = sunrise, 12 = noon, 18 = sunset).
export function sunDirection(hours) {
  const a = ((hours - 6) / 24) * Math.PI * 2;
  const x = Math.cos(a), y = Math.sin(a) * 0.92, z = 0.38;
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
}

// Everything the shader needs about light for one frame, plus auto exposure.
export function frameLighting(hours, eyeY) {
  const sun = sunDirection(hours);
  const sunE = sunIrradiance(eyeY, sun), amb = skyAmbient(eyeY, sun);
  // Clouds sit ~2 km up: their sunlight is redder at dusk and lasts after the
  // ground is already in shadow (that is what makes pink sunset clouds).
  const sunECloud = sunIrradiance(CLOUDS.bottom + 400, sun);
  // Auto exposure, like an eye/camera: brighter scene -> shorter exposure.
  const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  // At dusk the sky and sunlit clouds are the brightest thing in view, so a
  // camera exposes for them (otherwise sunset clouds blow out to white).
  const groundLum = (lum(sunE) * Math.max(sun[1], 0)) / Math.PI + lum(amb);
  const sceneLum = Math.max(groundLum, 0.1 * lum(sunECloud));
  const autoExp = Math.min(25, 0.8 * Math.pow(1.8 / Math.max(sceneLum, 1e-4), 0.6));
  return { sun, sunE, amb, sunECloud, autoExp };
}
