// The whole world is drawn by one fragment shader: no meshes, no textures.
// Every pixel casts a ray, finds the procedural terrain or ocean, lights it
// with a physically based sun + sky, and adds aerial perspective.

import { WORLD, ATMO, glf, glv3 } from './config.js';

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
  if (dif > 0.0) dif *= softShadow(p + n * 0.3, uSunDir);
  float skyVis = 0.5 + 0.5 * n.y;
  // cheap ambient occlusion: valleys are darker than ridges
  float ao = clamp(0.55 + (p.y - terrain(p.xz + n.xz * 6.0, 6)) * 0.08, 0.3, 1.0);
  vec3 bounceDir = normalize(vec3(-uSunDir.x, 0.0, -uSunDir.z));
  float bounce = max(dot(n, bounceDir), 0.0) * 0.15;
  vec3 light = uSunE * dif / PI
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
    vec3 deep = vec3(0.004, 0.018, 0.024) * (uSunE * max(uSunDir.y, 0.0) / PI + uSkyAmb);
    vec3 under = deep;
    if (t > 0.0) {
      vec3 pt = ro + rd * t;
      vec3 nt = terrainNormal(pt, t);
      vec3 absorb = exp(-(t - tw) * vec3(0.45, 0.09, 0.06));
      under = shadeTerrain(pt, nt, t) * absorb + deep * (1.0 - absorb);
    }
    col = mix(under, refl, fres) + uSunE * spec * fres;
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
  }

  if (!sky) {
    // aerial perspective: light scattered between the eye and the surface
    vec3 scat, trans;
    atmosphere(ro.y, rd, tEnd, 12, scat, trans);
    col = col * trans + scat;
  }

  col = acesFilm(col * uExposure);
  col = pow(col, vec3(1.0 / 2.2));
  // tiny dither to hide banding in the sky
  col += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
  fragColor = vec4(col, 1.0);
}`;
