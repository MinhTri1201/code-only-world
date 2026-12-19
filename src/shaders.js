// The whole world is drawn by one fragment shader: no meshes, no textures.
// Every pixel casts a ray, finds the procedural terrain or ocean, lights it
// with a physically based sun + sky, and adds aerial perspective.

import { WORLD, ATMO, CLOUDS, MOON, glf, glv3 } from './config.js';

export const VERT = /* glsl */ `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

export const FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
out vec4 fragColor;

uniform vec2  uRes;
uniform float uTime;
uniform vec3  uCamPos;
uniform mat3  uCamRot;      // columns: right, up, back
uniform float uTanHalfFov;
uniform vec3  uSunDir;
uniform vec3  uSunE;        // sunlight reaching the ground (CPU, atmosphere.js)
uniform vec3  uSkyAmb;      // sky ambient light (CPU, atmosphere.js)
uniform float uExposure;
uniform vec3  uSunECloud;   // sunlight at cloud height (stays on after ground sunset)
uniform vec3  uMoonDir;
uniform vec3  uMoonE;       // moonlight reaching the ground (0 by day)
uniform float uNight;       // 0 day .. 1 full night (star visibility)
uniform float uStarAngle;   // rotation of the starry sky

#define PI 3.14159265359
const float WATER_LEVEL = ${glf(WORLD.waterLevel)};
const float T_SCALE     = ${glf(WORLD.terrainScale)};
const float T_HEIGHT    = ${glf(WORLD.terrainHeight)};
const float T_TOP       = ${glf(WORLD.terrainHeight * 2)};
const float MAX_DIST    = ${glf(WORLD.maxDist)};

const float R_E   = ${glf(ATMO.earthRadius)};
const float R_A   = ${glf(ATMO.atmoRadius)};
const vec3  BETA_R = ${glv3(ATMO.betaR)};
const float BETA_M = ${glf(ATMO.betaM)};
const float H_R   = ${glf(ATMO.hR)};
const float H_M   = ${glf(ATMO.hM)};
const float MIE_G = ${glf(ATMO.mieG)};
const float SUN_I = ${glf(ATMO.sunIntensity)};

const float CL_BOT  = ${glf(CLOUDS.bottom)};
const float CL_TOP  = ${glf(CLOUDS.top)};
const float CL_MAX  = ${glf(CLOUDS.maxDist)};
const float CL_COV  = ${glf(CLOUDS.coverage)};
const float CL_EXT  = ${glf(CLOUDS.extinction)};
const vec2  CL_WIND = vec2(${glf(CLOUDS.wind[0])}, ${glf(CLOUDS.wind[1])});

const float MOON_R  = ${glf(MOON.radius)};
const vec3  MOON_TINT = ${glv3(MOON.tint)};

// ---------------------------------------------------------------- noise ----
// Must match terrain.js exactly (that is what you walk on).
float hash12(vec2 p) {
  p = 50.0 * fract(p * 0.3183099 + vec2(0.71, 0.113));
  return -1.0 + 2.0 * fract(p.x * p.y * (p.x + p.y));
}

// value noise + analytic derivatives
vec3 noised(vec2 x) {
  vec2 p = floor(x), w = fract(x);
  vec2 u  = w * w * w * (w * (w * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * w * w * (w * (w - 2.0) + 1.0);
  float a = hash12(p), b = hash12(p + vec2(1, 0));
  float c = hash12(p + vec2(0, 1)), d = hash12(p + vec2(1, 1));
  float k0 = a, k1 = b - a, k2 = c - a, k4 = a - b - c + d;
  return vec3(k0 + k1 * u.x + k2 * u.y + k4 * u.x * u.y,
              du * (vec2(k1, k2) + k4 * u.yx));
}

const mat2 M2 = mat2(0.8, -0.6, 0.6, 0.8);

// Erosion-like fbm: octaves are damped where the slope is already steep.
float terrain(vec2 xz, int octaves) {
  vec2 p = xz * T_SCALE;
  float a = 0.0, b = 1.0;
  vec2 d = vec2(0.0);
  for (int i = 0; i < 16; i++) {
    if (i >= octaves) break;
    vec3 n = noised(p);
    d += n.yz;
    a += b * n.x / (1.0 + dot(d, d));
    b *= 0.5;
    p = M2 * p * 2.0;
  }
  return T_HEIGHT * a;
}

// ------------------------------------------------------------ raymarch ----
float castTerrain(vec3 ro, vec3 rd, float tmax) {
  float tmin = 0.1;
  if (ro.y > T_TOP) {
    if (rd.y >= 0.0) return -1.0;
    tmin = max(tmin, (ro.y - T_TOP) / -rd.y);
  }
  if (rd.y > 0.0) tmax = min(tmax, (T_TOP - ro.y) / rd.y);
  float t = tmin;
  for (int i = 0; i < 400; i++) {
    vec3 p = ro + t * rd;
    float h = p.y - terrain(p.xz, 9);
    if (abs(h) < 0.0015 * t) return t;
    if (t > tmax) return -1.0;
    t += 0.4 * h;
  }
  return t > tmax ? -1.0 : t;
}

vec3 terrainNormal(vec3 p, float t) {
  int oct = int(clamp(15.0 - log2(1.0 + t * 0.1), 9.0, 15.0));
  vec2 e = vec2(0.0015 * t + 0.01, 0.0);
  return normalize(vec3(terrain(p.xz - e.xy, oct) - terrain(p.xz + e.xy, oct),
                        2.0 * e.x,
                        terrain(p.xz - e.yx, oct) - terrain(p.xz + e.yx, oct)));
}

float softShadow(vec3 ro, vec3 rd) {
  float res = 1.0, t = 0.5;
  for (int i = 0; i < 80; i++) {
    vec3 p = ro + t * rd;
    float h = p.y - terrain(p.xz, 8);
    res = min(res, 12.0 * h / t);
    t += clamp(h, 0.5 + t * 0.02, 80.0);
    if (res < -0.2 || p.y > T_TOP) break;
  }
  res = clamp(res, 0.0, 1.0);
  return res * res * (3.0 - 2.0 * res);
}

// ---------------------------------------------------------- atmosphere ----
float distToTop(float r, float mu) {
  float c = (r - R_A) * (r + R_A), b = r * mu;
  float sq = sqrt(max(b * b - c, 0.0));
  return b > 0.0 ? -c / (b + sq) : sq - b;
}
float distToGround(float r, float mu) {
  float c = (r - R_E) * (r + R_E), b = r * mu, disc = b * b - c;
  if (b >= 0.0 || disc < 0.0) return -1.0;
  return c / (-b + sqrt(disc));
}
float heightAt(float h0, float mu0, float s) {
  float r0 = R_E + h0, r = sqrt(r0 * r0 + s * s + 2.0 * r0 * mu0 * s);
  return h0 + (s * s + 2.0 * r0 * mu0 * s) / (r + r0);
}
vec2 opticalDepthToSun(float h, float mu) {
  float r = R_E + h;
  if (distToGround(r, mu) > 0.0) return vec2(-1.0);
  float ds = distToTop(r, mu) / 6.0;
  vec2 od = vec2(0.0);
  for (int j = 0; j < 6; j++) {
    float hh = heightAt(h, mu, ds * (float(j) + 0.5));
    od += exp(-vec2(hh / H_R, hh / H_M)) * ds;
  }
  return od;
}

// In-scattered light and transmittance along a view ray of length tMax.
void atmosphere(float h0, vec3 rd, float tMax, int steps, out vec3 scat, out vec3 trans) {
  h0 = max(h0, 1.0);
  float r0 = R_E + h0, mu0 = rd.y;
  float tEnd = min(distToTop(r0, mu0), tMax);
  float tg = distToGround(r0, mu0);
  if (tg > 0.0) tEnd = min(tEnd, tg);
  float nu = dot(rd, uSunDir);
  float pR = 3.0 / (16.0 * PI) * (1.0 + nu * nu);
  float g = MIE_G;
  float pM = 3.0 / (8.0 * PI) * ((1.0 - g * g) * (1.0 + nu * nu)) /
             ((2.0 + g * g) * pow(1.0 + g * g - 2.0 * g * nu, 1.5));
  vec2 od = vec2(0.0);
  vec3 sR = vec3(0.0), sM = vec3(0.0);
  for (int i = 0; i < 24; i++) {
    if (i >= steps) break;
    // quadratic sample spacing: dense near the eye, where the air is thickest
    float x = (float(i) + 0.5) / float(steps);
    float s = tEnd * x * x;
    float ds = tEnd * 2.0 * x / float(steps);
    float h = heightAt(h0, mu0, s);
    vec2 dd = exp(-vec2(h / H_R, h / H_M)) * ds;
    vec2 odMid = od + 0.5 * dd;
    od += dd;
    float muS = (r0 * uSunDir.y + s * nu) / (R_E + h);
    vec2 odL = opticalDepthToSun(h, muS);
    if (odL.x < 0.0) continue;
    vec3 att = exp(-(BETA_R * (odMid.x + odL.x) + BETA_M * 1.1 * (odMid.y + odL.y)));
    sR += att * dd.x;
    sM += att * dd.y;
  }
  scat  = SUN_I * (sR * BETA_R * pR + sM * BETA_M * pM);
  trans = exp(-(BETA_R * od.x + BETA_M * 1.1 * od.y));
}

vec3 skyColor(vec3 ro, vec3 rd, int steps) {
  vec3 scat, trans;
  atmosphere(ro.y, rd, 1e9, steps, scat, trans);
  return scat;
}

// -------------------------------------------------------------- clouds ----
// Cumulus layer between CL_BOT and CL_TOP: a 2D coverage map decides where
// clouds are and how tall they grow, 3D noise erodes the edges into puffs.
float hash13(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
float noise3(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1, 0, 0)), f.x),
                 mix(hash13(i + vec3(0, 1, 0)), hash13(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(hash13(i + vec3(0, 0, 1)), hash13(i + vec3(1, 0, 1)), f.x),
                 mix(hash13(i + vec3(0, 1, 1)), hash13(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}

// 0..1, how cloudy the column above xz is
// (fine = false skips the smallest octave: cheaper, for lighting and skipping)
float cloudCoverage(vec2 xz, bool fine) {
  vec2 q = (xz - CL_WIND * uTime) * 0.00042;
  float c = 0.5 * noised(q).x + 0.3 * noised(M2 * q * 2.6 + 3.7).x;
  if (fine) c += 0.14 * noised(M2 * M2 * q * 6.3 + 9.1).x;
  c = 0.5 + 0.5 * c;
  return smoothstep(1.0 - CL_COV - 0.12, 1.0 - CL_COV + 0.42, c);
}

// h01: 0 at the cloud base, 1 at CL_TOP. The coverage is thresholded by a
// height profile, so only the densest cores reach high up: flat bases and
// rounded, dome-like tops instead of straight walls.
float cloudShape(float h01, float cov) {
  float prof = smoothstep(0.0, 0.06, h01) * (1.0 - smoothstep(0.08, 1.0, h01));
  return clamp((cov - (1.0 - prof)) / max(prof, 0.05), 0.0, 1.0);
}

// Smooth large-scale shape only (no puffs): used to skip empty air quickly.
float cloudBase(vec3 p, bool fine) {
  float h01 = (p.y - CL_BOT) / (CL_TOP - CL_BOT);
  if (h01 < 0.0 || h01 > 1.0) return 0.0;
  return cloudShape(h01, cloudCoverage(p.xz, fine));
}

float cloudDensity(vec3 p, int octaves) {
  float base = cloudBase(p, octaves > 1);
  if (base < 0.03) return 0.0;
  // puffs: 3D noise that drifts with the wind and boils upward slowly
  vec3 q = (p - vec3(CL_WIND.x, -1.5, CL_WIND.y) * uTime) * 0.0026;
  float n = 0.0, a = 0.6, w = 0.0;
  for (int i = 0; i < 3; i++) {
    if (i >= octaves) break;
    n += a * noise3(q);
    w += a;
    q = q * 2.9 + vec3(1.7, 9.2, 4.1);
    a *= 0.45;
  }
  n /= w;
  // erode (remap): thin parts lose the most, cores stay solid
  float e = 0.15 + 0.6 * n;
  return clamp((base - e) / (1.0 - e) * 1.6, 0.0, 1.0);
}

float hgPhase(float c, float g) {
  float g2 = g * g;
  return (1.0 - g2) / (4.0 * PI * pow(1.0 + g2 - 2.0 * g * c, 1.5));
}

// Light + transmittance of the clouds along a ray segment that ends at tEnd.
// hazeCol: what distant clouds fade into (the sky / air colour behind them).
vec4 marchClouds(vec3 ro, vec3 rd, float tEnd, vec3 hazeCol) {
  float t0, t1;
  if (abs(rd.y) < 1e-4) {
    if (ro.y < CL_BOT || ro.y > CL_TOP) return vec4(0.0, 0.0, 0.0, 1.0);
    t0 = 0.0; t1 = CL_MAX;
  } else {
    float ta = (CL_BOT - ro.y) / rd.y, tb = (CL_TOP - ro.y) / rd.y;
    t0 = max(min(ta, tb), 0.0);
    t1 = max(ta, tb);
  }
  // Grazing rays: only the first 7 km inside the layer matter (the rest is
  // hidden behind it or lost in haze), which keeps the steps short.
  t1 = min(min(t1, t0 + 7000.0), min(tEnd, CL_MAX));
  if (t1 <= t0) return vec4(0.0, 0.0, 0.0, 1.0);

  // Coarse steps through empty air; when the smooth shape says "cloud",
  // step back and walk through it with short steps (detail where it shows).
  float dtc = clamp((t1 - t0) / 30.0, 50.0, 260.0);
  
  // per-pixel random start (changes every frame, so it averages out in motion)
  float jitter = hash13(vec3(gl_FragCoord.xy, 17.0 + floor(fract(uTime) * 61.0)));
  float t = t0 + dtc * jitter;
  bool fine = false;
  float missLen = 0.0, tDone = t0; // tDone: already walked finely up to here

  // lit by the sun, or by the moon once the sun has left the clouds
  bool byMoon = uSunECloud.x < 1e-3;
  vec3 lDir = byMoon ? uMoonDir : uSunDir;
  vec3 sunL = byMoon ? uMoonE : uSunECloud;
  float nu = dot(rd, lDir);
  float phase = mix(hgPhase(nu, 0.72), hgPhase(nu, -0.2), 0.35);
  float phase2 = mix(hgPhase(nu, 0.36), hgPhase(nu, -0.1), 0.35);
  vec3 col = vec3(0.0);
  float T = 1.0;
  for (int i = 0; i < 80; i++) {
    if (t > t1) break;
    vec3 p = ro + rd * t;
    if (!fine) {
      if (cloudBase(p, false) > 0.03) {
        fine = true; missLen = 0.0;
        t = max(t - dtc, tDone);
        t += clamp(t * 0.006, 30.0, 160.0) * jitter;
      }
      else t += dtc;
      continue;
    }
    // longer steps and fewer noise octaves far away
    float dtf = clamp(t * 0.006, 30.0, 160.0);
    float d = cloudDensity(p, t < 3500.0 ? 3 : (t < 9000.0 ? 2 : 1));
    if (d > 0.002) {
      missLen = 0.0;
      // optical depth towards the sun, 3 widening steps
      float od = 0.0;
      if (sunL.x > 1e-4) {
        od = cloudDensity(p + lDir * 90.0, 1) * 160.0
           + cloudBase(p + lDir * 420.0, false) * 0.6 * 520.0;
        od *= CL_EXT;
      }
      // two scattering "octaves" fake the bright multiple scattering of clouds
      float beer = exp(-od) * phase + 0.5 * exp(-0.25 * od) * phase2;
      float powder = 1.0 - 0.7 * exp(-d * 5.0);
      float h01 = (p.y - CL_BOT) / (CL_TOP - CL_BOT);
      vec3 L = sunL * beer * powder * 2.2
             + uSkyAmb * mix(0.35, 1.0, h01) * 1.1;
      float sT = exp(-CL_EXT * d * dtf);
      float fog = exp(-t * 0.00008) * smoothstep(CL_MAX, CL_MAX * 0.6, t);
      col += T * (L * (1.0 - sT) * fog + hazeCol * (1.0 - sT) * (1.0 - fog));
      T *= sT;
      if (T < 0.04) break;
      if (T * fog < 0.015) break; // the rest is lost in haze anyway
    } else if ((missLen += dtf) > 200.0) {
      fine = false; // left the cloud: back to big steps
      tDone = t;
    }
    t += dtf;
  }
  return vec4(col, T);
}

// ----------------------------------------------------------- night sky ----
// Stars: a jittered point per cell of a 3D grid, read on the unit sphere.
// Two layers (few bright, many faint), sizes kept to about one pixel.
vec3 starLayer(vec3 d, float scale, float density, float bright, float px) {
  vec3 q = d * scale;
  vec3 c = floor(q);
  float h = hash13(c + 17.3);
  if (h > density) return vec3(0.0);
  vec3 j = vec3(hash13(c + 3.1), hash13(c + 7.7), hash13(c + 11.9));
  vec3 sd = normalize((c + 0.25 + 0.5 * j) / scale);
  float ang = length(cross(d, sd));
  float r = h / density;                       // 0..1, used for brightness/colour
  float b = bright * pow(1.0 - r, 3.0) + bright * 0.06;
  // colour temperature: a few red/orange giants, many white, some blue
  vec3 tint = mix(vec3(1.0, 0.72, 0.5), vec3(0.75, 0.85, 1.0), hash13(c + 5.5));
  tint = mix(tint, vec3(1.0), 0.45);
  float tw = 0.75 + 0.25 * sin(uTime * (3.0 + 4.0 * j.x) + 40.0 * j.y); // twinkle
  return tint * b * tw * exp(-ang * ang / (px * px * 0.45));
}

vec3 nightSky(vec3 rd) {
  float px = 2.0 * uTanHalfFov / uRes.y;     // one pixel in radians
  // turn the sky with the time of day (around the axis the sun circles)
  float ca = cos(uStarAngle), sa = sin(uStarAngle);
  vec3 d = vec3(ca * rd.x + sa * rd.y, -sa * rd.x + ca * rd.y, rd.z);
  vec3 col = starLayer(d, 90.0, 0.012, 0.55, px) + starLayer(d, 210.0, 0.03, 0.06, px);
  // Milky Way: a faint, patchy band with darker dust lanes
  vec3 mwN = normalize(vec3(0.25, 0.42, 0.87));
  float band = exp(-pow(dot(d, mwN), 2.0) / 0.045);
  if (band > 0.01) {
    float n = 0.5 + 0.5 * (0.6 * noise3(d * 9.0) + 0.4 * noise3(d * 23.0));
    float dust = smoothstep(0.35, 0.75, noise3(d * 14.0 + 4.0)) * exp(-pow(dot(d, mwN), 2.0) / 0.006);
    col += vec3(0.85, 0.82, 0.95) * band * n * (1.0 - 0.7 * dust) * 0.0042;
    // faint unresolved stars along the band
    col += starLayer(d, 420.0, 0.08 * band, 0.02, px);
  }
  return col;
}

// Moon disk with darker "seas" and a soft glow in the air around it.
vec3 moonDisk(vec3 rd, vec3 trans) {
  float c = dot(rd, uMoonDir);
  if (c < 0.9) return vec3(0.0);
  vec3 u = normalize(cross(uMoonDir, vec3(0.0, 1.0, 0.0)));
  vec3 v = cross(u, uMoonDir);
  vec2 l = vec2(dot(rd, u), dot(rd, v)) / MOON_R;
  float r = length(l);
  float px = 2.0 * uTanHalfFov / uRes.y / MOON_R;
  float disk = 1.0 - smoothstep(1.0 - px, 1.0 + px, r);
  vec3 col = vec3(0.0);
  if (disk > 0.0) {
    float maria = smoothstep(0.05, 0.45, 0.5 + 0.5 * (0.7 * noised(l * 1.3 + 4.2).x + 0.3 * noised(l * 3.1 + 1.7).x));
    float craters = 0.9 + 0.1 * noised(l * 9.0).x;
    float limb = 0.85 + 0.15 * sqrt(max(1.0 - r * r, 0.0));
    float albedo = mix(1.0, 0.62, maria) * craters * limb;
    // pale by day, a bright white disk at night
    col = MOON_TINT * mix(1.4, 40.0, uNight) * albedo * disk;
  }
  // glow from moonlight scattered by the air (only matters at night)
  float g = max(c, 0.0);
  col += uMoonE * (2.5 * pow(g, 4000.0) + 0.06 * pow(g, 60.0));
  return col * trans;
}

// Moonlit sky: same blue scattering as by day, just very dim, brighter low
// down and around the moon. Cheap stand-in for a second atmosphere march.
vec3 moonSky(vec3 rd) {
  float mu = max(rd.y, 0.0);
  float c = max(dot(rd, uMoonDir), 0.0);
  return uMoonE * vec3(0.35, 0.55, 1.0) * 0.028 * (0.55 + 0.9 * pow(1.0 - mu, 3.0) + 0.6 * c * c);
}

// Soft shadow of the clouds on a point of the ground. Uses the smooth shape
// only (no puffs), so shadow edges are soft like real cloud shadows.
float cloudShadow(vec3 p) {
  float sy = max(uSunDir.y, 0.05);
  vec3 q = p + uSunDir * ((CL_BOT + 0.3 * (CL_TOP - CL_BOT) - p.y) / sy);
  float cov = cloudCoverage(q.xz, false);
  // vertical column of cloud left after the puffs erode the thin parts
  // (same erosion as cloudDensity with average noise)
  vec3 sh = vec3(cloudShape(0.12, cov), cloudShape(0.3, cov), cloudShape(0.55, cov));
  vec3 e = clamp((sh - 0.45) / 0.55 * 1.6, 0.0, 1.0);
  float col = (e.x + e.y + e.z) / 3.0 * (CL_TOP - CL_BOT) * 0.6;
  return max(exp(-CL_EXT * col / sy), 0.08);
}

// ----------------------------------------------------------- materials ----
vec3 terrainAlbedo(vec3 p, vec3 n) {
  float r = 0.5 + 0.5 * noised(p.xz * 0.04).x;
  float r2 = 0.5 + 0.5 * noised(p.xz * 0.6).x;
  vec3 rock  = mix(vec3(0.16, 0.13, 0.11), vec3(0.30, 0.26, 0.22), r * r2);
  float dry = smoothstep(0.3, 0.8, 0.5 + 0.5 * noised(p.xz * 0.004 + 7.0).x);
  vec3 grass = mix(vec3(0.040, 0.062, 0.022), vec3(0.085, 0.090, 0.040), r);
  grass = mix(grass, vec3(0.13, 0.11, 0.06), dry * 0.6); // patches of dry grass
  vec3 sand  = vec3(0.42, 0.37, 0.28);
  vec3 snow  = vec3(0.80, 0.84, 0.90);

  float grassAmt = smoothstep(0.72, 0.86, n.y + 0.08 * (r - 0.5));
  vec3 col = mix(rock, grass, grassAmt);
  float beach = 1.0 - smoothstep(WATER_LEVEL + 0.5, WATER_LEVEL + 3.5, p.y + 2.0 * r);
  col = mix(col, sand, beach * smoothstep(0.5, 0.8, n.y));
  float snowAmt = smoothstep(70.0, 95.0, p.y + 25.0 * r) * smoothstep(0.5, 0.75, n.y);
  return mix(col, snow, snowAmt);
}

vec3 shadeTerrain(vec3 p, vec3 n, float t) {
  vec3 alb = terrainAlbedo(p, n);
  float dif = max(dot(n, uSunDir), 0.0);
  if (dif > 0.0 && uSunE.x > 1e-4) dif *= softShadow(p + n * 0.3, uSunDir) * cloudShadow(p);
  // moonlight (only at night, when the sun needs no shadow ray)
  float mdif = max(dot(n, uMoonDir), 0.0);
  if (mdif > 0.0 && uMoonE.x > 1e-4) mdif *= softShadow(p + n * 0.3, uMoonDir);
  float skyVis = 0.5 + 0.5 * n.y;
  // cheap ambient occlusion: valleys are darker than ridges
  float ao = clamp(0.55 + (p.y - terrain(p.xz + n.xz * 6.0, 6)) * 0.08, 0.3, 1.0);
  vec3 bounceDir = normalize(vec3(-uSunDir.x, 0.0, -uSunDir.z));
  float bounce = max(dot(n, bounceDir), 0.0) * 0.15;
  vec3 light = uSunE * dif / PI
             + uMoonE * mdif / PI
             + uSkyAmb * skyVis * ao
             + uSunE * max(uSunDir.y, 0.0) * alb * bounce / PI * ao;
  return alb * light;
}

// --------------------------------------------------------------- water ----
vec3 waterNormal(vec2 xz, float t) {
  float fade = exp(-t * 0.004);
  vec3 n1 = noised(xz * 0.18 + uTime * vec2(0.35, 0.20));
  vec3 n2 = noised(M2 * xz * 0.55 - uTime * vec2(0.10, 0.45));
  vec3 n3 = noised(M2 * M2 * xz * 1.7 + uTime * vec2(-0.6, 0.3));
  vec2 g = n1.yz * 0.18 * 0.35 + n2.yz * 0.55 * 0.12 + n3.yz * 1.7 * 0.03;
  return normalize(vec3(-g.x * fade, 1.0, -g.y * fade));
}

// ---------------------------------------------------------------- main ----
vec3 acesFilm(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  vec2 uv = (2.0 * gl_FragCoord.xy - uRes) / uRes.y;
  vec3 ro = uCamPos;
  vec3 rd = normalize(uCamRot * vec3(uv * uTanHalfFov, -1.0));

  float tw = rd.y < 0.0 ? (WATER_LEVEL - ro.y) / rd.y : -1.0;
  // Under water we only need terrain ~60 m deep: stop marching there.
  float tmax = tw > 0.0 ? min(MAX_DIST, tw + 60.0) : MAX_DIST;
  float t = castTerrain(ro, rd, tmax);

  vec3 col;
  float tEnd;
  bool sky = false;

  if (tw > 0.0 && (t < 0.0 || tw < t)) {
    // --- ocean surface
    vec3 p = ro + rd * tw;
    vec3 n = waterNormal(p.xz, tw);
    float fres = 0.02 + 0.98 * pow(1.0 - max(dot(n, -rd), 0.0), 5.0);
    vec3 rr = reflect(rd, n);
    rr.y = abs(rr.y);
    vec3 refl = skyColor(p, rr, 8);
    float spec = pow(max(dot(rr, uSunDir), 0.0), 900.0) * 60.0;
    float mspec = pow(max(dot(rr, uMoonDir), 0.0), 700.0) * 60.0;
    refl += moonSky(rr);
    vec3 deep = vec3(0.004, 0.018, 0.024) * (uSunE * max(uSunDir.y, 0.0) / PI + uSkyAmb);
    vec3 under = deep;
    if (t > 0.0) {
      vec3 pt = ro + rd * t;
      vec3 nt = terrainNormal(pt, t);
      vec3 absorb = exp(-(t - tw) * vec3(0.45, 0.09, 0.06));
      under = shadeTerrain(pt, nt, t) * absorb + deep * (1.0 - absorb);
    }
    col = mix(under, refl, fres) + (uSunE * spec * cloudShadow(p) + uMoonE * mspec) * fres;
    tEnd = tw;
  } else if (t > 0.0) {
    // --- land
    vec3 p = ro + rd * t;
    vec3 n = terrainNormal(p, t);
    col = shadeTerrain(p, n, t);
    tEnd = t;
  } else {
    // --- sky + sun disk
    sky = true;
    vec3 scat, trans;
    atmosphere(ro.y, rd, 1e9, 16, scat, trans);
    float sunCos = dot(rd, uSunDir);
    float disk = smoothstep(0.99996, 0.99999, sunCos);
    col = scat + trans * SUN_I * 4000.0 * disk;
    col += vec3(0.0006, 0.0009, 0.0018); // faint night-sky glow
    vec3 msky = moonSky(rd);
    col += msky + moonDisk(rd, trans);
    if (uNight > 0.0) col += nightSky(rd) * trans * uNight * uNight; // stars come out late
    vec4 cl = marchClouds(ro, rd, 1e9, scat + msky);
    col = col * cl.w + cl.xyz;
  }

  if (!sky) {
    // aerial perspective: light scattered between the eye and the surface
    vec3 scat, trans;
    atmosphere(ro.y, rd, tEnd, 12, scat, trans);
    col = col * trans + scat + moonSky(rd) * (1.0 - trans.z);
    // clouds between the eye and the ground (only when flying near/above them)
    if (ro.y > CL_BOT - 50.0) {
      vec4 cl = marchClouds(ro, rd, tEnd, skyColor(ro, vec3(rd.x, abs(rd.y), rd.z), 8));
      col = col * cl.w + cl.xyz;
    }
  }

  // night vision (rods): colours fade and shift to blue in moonlight
  float lumN = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(col, lumN * vec3(0.5, 0.74, 1.3), 0.5 * uNight);

  col = acesFilm(col * uExposure);
  col = pow(col, vec3(1.0 / 2.2));
  // tiny dither to hide banding in the sky
  col += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
  fragColor = vec4(col, 1.0);
}`;
