// Saltglass Key: the whole level is drawn by one fragment shader.
// No meshes, no textures: the island, forest, rocks, sea, the Meridian Array
// station (outside and inside), the Shrike drones and the gun are all
// distance functions and noise, lit by the same physical sun and sky as
// the main world (the sky code is shared from ../shaders.js).

import { ATMO, CLOUDS, MOON, TREES, glf, glv3 } from '../config.js';
import { SKY_GLSL } from '../shaders.js';
import { ISLAND, STATION, MAX_DRONES, MAX_BOLTS } from './config.js';

export { VERT } from '../shaders.js';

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
uniform vec3  uSunE;
uniform vec3  uSkyAmb;
uniform float uExposure;
uniform vec3  uSunECloud;
uniform vec3  uMoonDir;
uniform vec3  uMoonE;
uniform float uNight;
uniform float uStarAngle;
// game
uniform vec4  uDrone[${MAX_DRONES}];   // xyz position, w: 1 alive / 0 gone
uniform vec4  uDroneB[${MAX_DRONES}];  // x yaw, y tilt, z hit flash 0..1, w explosion 0..1 (0 = none)
uniform vec4  uBolt[${MAX_BOLTS}];     // xyz position, w: 1 active
uniform vec4  uTracerA;   // xyz muzzle, w fade 0..1
uniform vec3  uTracerB;   // hit point
uniform vec4  uGun;       // x visible, y recoil 0..1, z muzzle flash 0..1, w bob phase
uniform vec2  uGunLight;  // x sun visibility at the eye, y indoors 0..1
uniform float uCore;      // 1 core running, 0 shut down
uniform vec4  uMast[3];   // xyz base of each antenna mast, w height

#define PI 3.14159265359
const float WATER_LEVEL = ${glf(ISLAND.water)};
const float T_TOP  = ${glf(ISLAND.maxH)};
const float MAX_DIST = 9000.0;
const vec2  ISL_R  = vec2(${glf(ISLAND.radius[0])}, ${glf(ISLAND.radius[1])});
const float PAD_H  = ${glf(ISLAND.padH)};
const float FL     = ${glf(ISLAND.padH)};
const float HALL_Z = ${glf(ISLAND.hallZ)};
const vec3  ST_MIN = ${glv3(STATION.min)};
const vec3  ST_MAX = ${glv3(STATION.max)};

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
const float CL_COV  = ${glf(ISLAND.cloudCoverage)};
const float CL_EXT  = ${glf(CLOUDS.extinction)};
const vec2  CL_WIND = vec2(${glf(CLOUDS.wind[0])}, ${glf(CLOUDS.wind[1])});

const float TREE_CELL = ${glf(TREES.cell)};
const float TREE_NEAR = ${glf(TREES.near)};
const float TREE_TOP  = ${glf(TREES.maxHeight + 2)};

const float MOON_R  = ${glf(MOON.radius)};
const vec3  MOON_TINT = ${glv3(MOON.tint)};

// ---------------------------------------------------------------- noise ----
// Must match world.js (that is what you walk on). The hash works on integer
// lattice points with integer math, so it is bit-exact on every GPU and in
// JS (a float hash amplifies tiny rounding/FMA differences into metres).
float hash12(vec2 p) {
  uvec2 q = uvec2(ivec2(p) + 32768);
  uint h = (q.x * 1597334677u) ^ (q.y * 3812015801u);
  h = (h ^ (h >> 16u)) * 2246822519u;
  h ^= h >> 13u;
  return float(h >> 8u) * (2.0 / 16777216.0) - 1.0;
}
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

// --------------------------------------------------------------- island ----
float pathX(float z) {
  return (28.0 * sin(z * 0.012 + 1.3) + 11.0 * sin(z * 0.033 + 0.4)) * smoothstep(-112.0, -60.0, z);
}
float padMask(vec2 xz) {
  return (1.0 - smoothstep(16.0, 28.0, abs(xz.x))) * (1.0 - smoothstep(18.0, 30.0, abs(xz.y + 112.0)));
}
float cliffLine(float x) {
  return -128.0 + 9.0 * noised(vec2(x * 0.012, 4.0)).x * smoothstep(12.0, 45.0, abs(x));
}

// Island: a warped ellipse of land rising from a black-sand beach in the
// south to a plateau, then a 40 m basalt cliff wall in the north. Detail is
// erosion-like fbm, flat on the beach and the station apron, rugged above.
float terrain(vec2 xz, int octaves) {
  // well inland the coastline can't reach (|warp| < 0.19): skip its noise
  float r0 = length(xz / ISL_R);
  float shore = 1.0;
  if (r0 > 0.75) {
    float w = 0.13 * noised(xz * 0.0045 + vec2(3.1, 7.7)).x + 0.06 * noised(xz * 0.013 + vec2(1.3, 2.9)).x;
    float land = 1.0 - (r0 + w);
    float north = smoothstep(0.0, -250.0, xz.y);
    shore = smoothstep(-mix(0.30, 0.10, north), mix(0.06, 0.02, north), land);
  }
  float pad = padMask(xz);
  float rise = mix(2.2 + 24.0 * smoothstep(240.0, -90.0, xz.y), PAD_H, pad);
  float zc = cliffLine(xz.x);
  float ridge = 1.0 - smoothstep(150.0, 260.0, abs(xz.x));
  float cliff = 42.0 * smoothstep(zc, zc - 20.0, xz.y) * ridge;
  vec2 p = xz * 0.011;
  float a = 0.0, b = 1.0;
  vec2 d = vec2(0.0);
  for (int i = 0; i < 12; i++) {
    if (i >= octaves) break;
    vec3 n = noised(p);
    d += n.yz;
    a += b * n.x / (1.0 + dot(d, d));
    b *= 0.5;
    p = M2 * p * 2.0;
  }
  float detAmp = mix(0.8, 9.0, smoothstep(2.5, 14.0, rise + cliff)) * (1.0 - pad);
  float hl = rise + cliff + detAmp * a;
  if (shore >= 1.0) return hl;
  float sea = -26.0 + 5.0 * noised(xz * 0.006).x;
  return mix(sea, hl, shore);
}

// ------------------------------------------------------------ raymarch ----
float castTerrain(vec3 ro, vec3 rd, float tmin, float tmax, out vec3 can) {
  can = vec3(-1.0);
  bool inside = false;
  tmin = max(tmin, 0.1);
  if (ro.y > T_TOP) {
    if (rd.y >= 0.0) return -1.0;
    tmin = max(tmin, (ro.y - T_TOP) / -rd.y);
  }
  if (rd.y > 0.0) tmax = min(tmax, (T_TOP - ro.y) / rd.y);
  float t = tmin;
  for (int i = 0; i < 360; i++) {
    vec3 p = ro + t * rd;
    float h = p.y - terrain(p.xz, 9);
    if (t < TREE_NEAR) {
      bool now = h < TREE_TOP;
      if (now && !inside) { if (can.x < 0.0) can.x = t; else can.z = t; }
      if (!now && inside && can.y < 0.0) can.y = t;
      inside = now;
    }
    if (abs(h) < 0.0015 * t) return t;
    if (t > tmax) return -1.0;
    t += 0.33 * h;   // the cliffs are steep: smaller steps than the main world
  }
  return t > tmax ? -1.0 : t;
}

vec3 terrainNormal(vec3 p, float t) {
  int oct = int(clamp(13.0 - log2(1.0 + t * 0.1), 9.0, 12.0));
  vec2 e = vec2(max(0.012, 1.5 * t * uTanHalfFov / uRes.y), 0.0);
  return normalize(vec3(terrain(p.xz - e.xy, oct) - terrain(p.xz + e.xy, oct),
                        2.0 * e.x,
                        terrain(p.xz - e.yx, oct) - terrain(p.xz + e.yx, oct)));
}

float softShadow(vec3 ro, vec3 rd) {
  float res = 1.0, t = 0.3;
  for (int i = 0; i < 64; i++) {
    vec3 p = ro + t * rd;
    float h = p.y - terrain(p.xz, 7);
    res = min(res, 12.0 * h / t);
    t += clamp(h, 0.3 + t * 0.02, 60.0);
    if (res < -0.2 || p.y > T_TOP) break;
  }
  res = clamp(res, 0.0, 1.0);
  return res * res * (3.0 - 2.0 * res);
}

${SKY_GLSL}
// ---------------------------------------------------------------- misc ----
float sdBox(vec3 p, vec3 b) {
  vec3 q = abs(p) - b;
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0);
}
float sdBox2(vec2 p, vec2 b) {
  vec2 q = abs(p) - b;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
}
float sdCapsule(vec3 p, vec3 a, vec3 b, float r) {
  vec3 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h) - r;
}
vec2 boxHit(vec3 ro, vec3 rd, vec3 bmin, vec3 bmax) {
  vec3 inv = 1.0 / rd;
  vec3 t0 = (bmin - ro) * inv, t1 = (bmax - ro) * inv;
  vec3 tn = min(t0, t1), tf = max(t0, t1);
  return vec2(max(max(tn.x, tn.y), tn.z), min(min(tf.x, tf.y), tf.z));
}
vec2 sphereHit(vec3 ro, vec3 rd, vec3 c, float r) {
  vec3 oc = ro - c;
  float b = dot(oc, rd), cc = dot(oc, oc) - r * r, h = b * b - cc;
  if (h < 0.0) return vec2(-1.0);
  h = sqrt(h);
  return vec2(-b - h, -b + h);
}
// polar repetition around y: returns (radius-ish x, offset y) in the sector
vec2 polar(vec2 xz, float n, float offset) {
  float sector = 2.0 * PI / n;
  float a = atan(xz.y, xz.x) + offset;
  a = mod(a + 0.5 * sector, sector) - 0.5 * sector;
  return length(xz) * vec2(cos(a), sin(a));
}
// --------------------------------------------------------- trees + rocks ----
float pathMask(vec2 xz) {   // 1 on the trail from the beach to the station
  float inZ = smoothstep(276.0, 262.0, xz.y) * smoothstep(-122.0, -112.0, xz.y);
  return (1.0 - smoothstep(1.6, 3.0, abs(xz.x - pathX(xz.y)))) * inZ;
}
float clearing(vec2 xz) {   // 0 where nothing may grow: trail, apron, station
  float trail = smoothstep(4.5, 7.5, abs(xz.x - pathX(xz.y)));
  trail = max(trail, 1.0 - smoothstep(276.0, 262.0, xz.y));
  return trail * (1.0 - smoothstep(0.0, 0.3, padMask(xz) + 0.3 * padMask(xz * 0.8)));
}
float forestPatch(vec2 xz) {
  float f = 0.5 + 0.5 * (0.65 * noised(xz * 0.006 + 31.0).x + 0.35 * noised(xz * 0.021 - 7.0).x);
  return smoothstep(0.22, 0.44, f);
}
float forestMask(vec2 xz, float h, float ny) {
  float hOK = smoothstep(3.5, 6.0, h) * (1.0 - smoothstep(76.0, 80.0, h));
  return forestPatch(xz) * hOK * smoothstep(0.84, 0.94, ny) * clearing(xz);
}

struct Tree {
  vec3 pos;
  float h;       // height (rock: size)
  float r;       // crown radius (rock: bound radius)
  float conifer;
  float seed;
  float rock;    // 1 = boulder
};

bool treeAt(vec2 cell, out Tree tr) {
  float h1 = hash13(vec3(cell, 1.7));
  vec2 jit = (vec2(hash13(vec3(cell, 5.3)), hash13(vec3(cell, 9.1))) - 0.5) * 0.6;
  vec2 pos = (cell + 0.5 + jit) * TREE_CELL;
  float cellR = (0.5 - max(abs(jit.x), abs(jit.y))) * TREE_CELL - 0.1;
  float rk = hash13(vec3(cell, 8.8));
  float r3 = hash13(vec3(cell, 3.3)), r4 = hash13(vec3(cell, 4.4));
  // boulders: on the beach, in the forest, and many at the foot of the cliffs
  float cliffBase = 1.0 - smoothstep(0.0, 30.0, abs(pos.y - cliffLine(pos.x) - 8.0));
  float rockProb = (0.10 + 0.35 * cliffBase) * clearing(pos);
  if (rk < rockProb) {
    float g = terrain(pos, 6);
    if (g < WATER_LEVEL - 1.5) return false;
    float s = mix(0.6, 2.0 + 1.6 * cliffBase, r3 * r3);
    s = min(s, cellR / 1.2);
    tr.pos = vec3(pos.x, g - 0.3 * s, pos.y);
    tr.h = s * 1.1;
    tr.r = s * 1.2;
    tr.conifer = 0.0;
    tr.seed = r4;
    tr.rock = 1.0;
    return true;
  }
  if (h1 > 0.9 * forestPatch(pos)) return false;
  float g = terrain(pos, 5);
  if (g < 3.5 || g > 80.0) return false;
  float g3 = terrain(pos, 3);
  float gx = terrain(pos + vec2(3.0, 0.0), 3), gz = terrain(pos + vec2(0.0, 3.0), 3);
  float ny = 3.0 / length(vec3(g3 - gx, 3.0, g3 - gz));
  if (h1 > 0.9 * forestMask(pos, g, ny)) return false;
  tr.pos = vec3(pos.x, g, pos.y);
  tr.h = mix(7.0, 17.0, r3 * r3);
  tr.conifer = r4 > 0.18 ? 1.0 : 0.0;   // mostly pines, a few broadleaf trees
  tr.r = tr.conifer > 0.5 ? tr.h * 0.24 : tr.h * 0.36;
  tr.r = min(tr.r, cellR);
  tr.seed = r4;
  tr.rock = 0.0;
  return true;
}

float rockSDF(vec3 q, Tree tr) {
  float s = tr.h / 1.1;
  float a = tr.seed * 6.28;
  q.xz = mat2(cos(a), -sin(a), sin(a), cos(a)) * q.xz;
  vec3 c = q - vec3(0.0, 0.3 * s, 0.0);
  float d = (length(c / vec3(1.0, 0.62, 0.82)) - s) * 0.62;
  // a few flat fracture planes make it look broken, not blobby
  d = max(d, dot(c, normalize(vec3(0.6, 0.5, 0.2))) - 0.55 * s);
  d = max(d, dot(c, normalize(vec3(-0.5, 0.7, -0.4))) - 0.5 * s);
  d = max(d, dot(c, normalize(vec3(0.1, 0.3, -0.9))) - 0.6 * s);
  d += s * 0.16 * (noise3(q * 1.3 / s + tr.seed * 20.0) - 0.5) + s * 0.05 * (noise3(q * 4.0 / s) - 0.5);
  return d;
}

float treeSDF(vec3 q, Tree tr, out float mat) {
  if (tr.rock > 0.5) { mat = 2.0; return rockSDF(q, tr); }
  float crown;
  if (tr.conifer > 0.5) {
    float L = tr.h * 0.82;
    float y = tr.h - q.y;
    float rho = length(q.xz);
    float tanA = tr.r / L;
    float ph = y * 0.75 - rho * 0.32 + tr.seed * 7.0;
    float f = fract(ph);
    float tier = 0.62 + 0.38 * pow(f, 0.7) * (1.0 - smoothstep(0.86, 1.0, f));
    float ang = atan(q.z, q.x);
    float branches = 0.82 + 0.18 * sin(ang * 7.0 + floor(ph) * 2.3);
    crown = (rho - tanA * y * tier * branches) * 0.8;
    crown = max(crown, max(-y, y - L));
    crown -= 0.5 * (noise3(q * 1.3 + tr.seed * 31.0) - 0.5) + 0.3 * (noise3(q * 3.1) - 0.5);
  } else {
    float ry = tr.h * 0.34;
    vec3 c = vec3(0.0, tr.h * 0.62, 0.0);
    vec3 rad = vec3(tr.r, ry, tr.r);
    crown = (length((q - c) / rad) - 1.0) * min(tr.r, ry);
    for (int k = 0; k < 3; k++) {
      float a = tr.seed * 6.28 + float(k) * 2.1;
      vec3 o = vec3(cos(a) * 0.45 * tr.r, (hash13(vec3(tr.seed, float(k), 2.0)) - 0.3) * ry, sin(a) * 0.45 * tr.r);
      float s = 0.55 + 0.2 * hash13(vec3(float(k), tr.seed, 5.0));
      crown = min(crown, (length((q - c - o) / (rad * s)) - 1.0) * min(tr.r, ry) * s);
    }
    crown -= 1.2 * (noise3(q * 0.55 + tr.seed * 31.0) - 0.5) + 0.5 * (noise3(q * 1.5 + 7.0) - 0.5);
  }
  float rt = 0.1 + 0.014 * tr.h;
  float trunk = max(length(q.xz) - rt * (1.0 - 0.25 * q.y / tr.h), max(q.y - tr.h * 0.7, -q.y - 2.0));
  mat = trunk < crown ? 1.0 : 0.0;
  return min(crown, trunk);
}

float castTrees(vec3 ro, vec3 rd, float t0, float t1, out Tree hitTree, out float matOut) {
  matOut = 0.0;
  t1 = min(t1, TREE_NEAR);
  if (t1 <= t0) return -1.0;
  vec2 p0 = (ro.xz + rd.xz * t0) / TREE_CELL;
  vec2 cell = floor(p0);
  vec2 dir = rd.xz;
  vec2 st = vec2(dir.x >= 0.0 ? 1.0 : -1.0, dir.y >= 0.0 ? 1.0 : -1.0);
  vec2 inv = TREE_CELL / max(abs(dir), vec2(1e-6));
  vec2 tNext = t0 + ((cell + max(st, 0.0)) - p0) * st * inv;
  float tc = t0;
  for (int i = 0; i < 32; i++) {
    float tOut = min(tNext.x, tNext.y);
    Tree tr;
    if (treeAt(cell, tr)) {
      float yMin = min(ro.y + rd.y * tc, ro.y + rd.y * tOut);
      if (yMin < tr.pos.y + tr.h + 0.6) {
        vec2 oc = ro.xz - tr.pos.xz;
        float R = tr.r + 0.8;
        float a = dot(rd.xz, rd.xz), b = dot(oc, rd.xz), c = dot(oc, oc) - R * R;
        float disc = b * b - a * c;
        if (disc > 0.0) {
          float sq = sqrt(disc);
          float ta = max((-b - sq) / a, t0), tb = min((-b + sq) / a, t1);
          if (abs(rd.y) > 1e-5) {
            float ya = (tr.pos.y - 2.0 - ro.y) / rd.y, yb = (tr.pos.y + tr.h + 0.6 - ro.y) / rd.y;
            ta = max(ta, min(ya, yb));
            tb = min(tb, max(ya, yb));
          }
          float t = ta;
          for (int k = 0; k < 28; k++) {
            if (t > tb) break;
            float m;
            float d = treeSDF(ro + rd * t - tr.pos, tr, m);
            if (d < 0.003 * t + 0.01) { hitTree = tr; matOut = m; return t; }
            t += max(d * 0.7, 0.03);
          }
        }
      }
    }
    if (tOut > t1) break;
    tc = tOut;
    if (tNext.x < tNext.y) { tNext.x += inv.x; cell.x += st.x; }
    else                   { tNext.y += inv.y; cell.y += st.y; }
  }
  return -1.0;
}

vec3 treeNormal(vec3 q, Tree tr) {
  float m;
  vec2 e = vec2(tr.rock > 0.5 ? 0.02 : 0.06, 0.0);
  return normalize(vec3(treeSDF(q + e.xyy, tr, m) - treeSDF(q - e.xyy, tr, m),
                        treeSDF(q + e.yxy, tr, m) - treeSDF(q - e.yxy, tr, m),
                        treeSDF(q + e.yyx, tr, m) - treeSDF(q - e.yyx, tr, m)));
}

vec3 shadeTree(vec3 p, vec3 rd, Tree tr, float mat) {
  vec3 q = p - tr.pos;
  vec3 n = treeNormal(q, tr);
  float m;
  vec3 alb;
  float ao;
  if (mat > 1.5) {
    // basalt boulder, moss on top in the forest, salt crust near the sea
    float g = noise3(p * 2.1);
    alb = mix(vec3(0.045, 0.043, 0.042), vec3(0.10, 0.095, 0.09), g * noise3(p * 7.0 + 3.0));
    float moss = smoothstep(0.55, 0.85, n.y + 0.3 * (noise3(p * 1.7) - 0.5)) * smoothstep(4.0, 8.0, tr.pos.y);
    alb = mix(alb, vec3(0.05, 0.075, 0.025), moss);
    float salt = (1.0 - smoothstep(1.0, 3.5, p.y)) * smoothstep(0.55, 0.8, noise3(p * 5.0));
    alb = mix(alb, vec3(0.32, 0.31, 0.29), salt * 0.6);
    ao = clamp(0.4 + 0.6 * treeSDF(q + n * 0.4, tr, m) / 0.4, 0.2, 1.0);
    ao *= mix(0.6, 1.0, smoothstep(0.0, 0.8, q.y + 0.3 * tr.h));
  } else {
    vec3 nn = vec3(noise3(q * 3.5), noise3(q * 3.5 + 11.0), noise3(q * 3.5 + 23.0)) - 0.5;
    if (mat < 0.5) n = normalize(n + nn * 0.9);
    float clump = 0.75 + 0.5 * noise3(q * 0.9 + 5.0);
    if (mat > 0.5) alb = vec3(0.075, 0.058, 0.042);
    else if (tr.conifer > 0.5) alb = mix(vec3(0.020, 0.038, 0.022), vec3(0.032, 0.050, 0.026), tr.seed);
    else alb = mix(vec3(0.034, 0.052, 0.017), vec3(0.062, 0.072, 0.024), tr.seed);
    if (mat < 0.5) alb *= clump;
    else alb *= 0.8 + 0.4 * noise3(q * vec3(6.0, 0.8, 6.0));
    ao = clamp(0.35 + 0.65 * treeSDF(q + n * 1.2, tr, m) / 1.2, 0.15, 1.0);
    ao *= mix(0.45, 1.0, clamp(q.y / tr.h, 0.0, 1.0));
  }
  float dif = max(dot(n, uSunDir), 0.0);
  float sh = 0.0;
  if (uSunE.x > 1e-4) {
    sh = softShadow(p + n * 0.3, uSunDir) * cloudShadow(p);
    float k = tr.rock > 0.5 ? 0.6 : 2.0;
    sh *= clamp(0.3 + 0.7 * treeSDF(q + uSunDir * k, tr, m) / k, 0.0, 1.0);
  }
  float transl = mat > 0.5 ? 0.0 : pow(max(dot(rd, uSunDir), 0.0), 6.0) * 0.5;
  float mdif = max(dot(n, uMoonDir), 0.0);
  vec3 light = uSunE * (dif + transl) * sh / PI
             + uMoonE * mdif * ao / PI
             + uSkyAmb * (0.55 + 0.45 * n.y) * ao;
  return alb * light;
}

vec2 treeShadowAO(vec3 p, vec3 L) {
  float sh = 1.0, ao = 1.0;
  vec2 cell = floor(p.xz / TREE_CELL);
  Tree tr;
  if (treeAt(cell, tr)) {
    vec2 dxz = p.xz - tr.pos.xz;
    ao = 1.0 - (tr.rock > 0.5 ? 0.6 : 0.5) * exp(-dot(dxz, dxz) / (tr.r * tr.r * 0.9));
  }
  if (L.y < 0.05) return vec2(sh, ao);
  vec2 sxz = L.xz / L.y;
  for (int i = 0; i < 3; i++) {
    vec2 c = floor((p.xz + sxz * (float(i) * 5.0 + 2.0)) / TREE_CELL);
    if (i > 0 && c == cell) continue;
    cell = c;
    if (!treeAt(c, tr)) continue;
    vec3 C = tr.pos + vec3(0.0, tr.rock > 0.5 ? tr.h * 0.35 : tr.h * (tr.conifer > 0.5 ? 0.45 : 0.62), 0.0);
    float R = tr.r * (tr.rock > 0.5 ? 0.7 : (tr.conifer > 0.5 ? 0.9 : 1.0));
    vec3 v = C - p;
    float tca = dot(v, L);
    if (tca < 0.0) continue;
    float dd = sqrt(max(dot(v, v) - tca * tca, 0.0));
    sh *= 1.0 - 0.85 * smoothstep(R + 0.05 * tca, R * 0.4, dd);
  }
  return vec2(sh, ao);
}

vec2 forestCover(vec3 p, vec3 n, float t) {
  float m = forestMask(p.xz, p.y, n.y);
  if (m < 0.01) return vec2(0.0);
  float avgCover = 0.9 * m * 0.55;
  float px = t * 2.0 * uTanHalfFov / uRes.y;
  float k = smoothstep(TREE_CELL * 0.25, TREE_CELL * 1.0, px);
  float dots = 0.0, sdots = 0.0;
  if (k < 1.0) {
    vec2 cell = floor(p.xz / TREE_CELL);
    float h1 = hash13(vec3(cell, 1.7));
    if (h1 < 0.9 * m) {
      vec2 jit = (vec2(hash13(vec3(cell, 5.3)), hash13(vec3(cell, 9.1))) - 0.5) * 0.6;
      vec2 c = (cell + 0.5 + jit) * TREE_CELL;
      float r = min(mix(2.6, 5.5, hash13(vec3(cell, 3.3))), (0.5 - max(abs(jit.x), abs(jit.y))) * TREE_CELL - 0.1);
      dots = smoothstep(r, r * 0.4, length(p.xz - c));
    }
    if (uSunDir.y > 0.05) {
      vec2 o = p.xz + uSunDir.xz / uSunDir.y * 6.0;
      vec2 cs = floor(o / TREE_CELL);
      if (hash13(vec3(cs, 1.7)) < 0.9 * m) {
        vec2 jit = (vec2(hash13(vec3(cs, 5.3)), hash13(vec3(cs, 9.1))) - 0.5) * 0.6;
        vec2 c = (cs + 0.5 + jit) * TREE_CELL;
        sdots = smoothstep(3.8, 1.8, length(o - c));
      }
    }
  }
  return vec2(mix(dots, avgCover, k), mix(sdots, avgCover * 0.6, k) * (1.0 - mix(dots, avgCover, k)));
}

// ----------------------------------------------------------- materials ----
// Hexagonal basalt columns: returns (cell id hash, distance to the cell edge)
vec3 hexCell(vec2 p) {
  const vec2 s = vec2(1.0, 1.7320508);
  vec4 hc = floor(vec4(p, p - vec2(0.5, 1.0)) / s.xyxy) + 0.5;
  vec4 h = vec4(p - hc.xy * s, p - (hc.zw + 0.5) * s);
  vec4 r = dot(h.xy, h.xy) < dot(h.zw, h.zw) ? vec4(h.xy, hc.xy) : vec4(h.zw, hc.zw + 0.5);
  vec2 a = abs(r.xy);
  float edge = 0.5 - max(dot(a, s * 0.5), a.x);
  return vec3(hash13(vec3(r.zw, 2.0)), edge, hash13(vec3(r.zw, 9.0)));
}

// albedo + a perturbed normal (basalt columns on the cliff, ripples in sand)
vec3 terrainAlbedo(vec3 p, inout vec3 n, out float wet, float t) {
  float r = 0.5 + 0.5 * noised(p.xz * 0.04).x;
  float r2 = 0.5 + 0.5 * noised(p.xz * 0.6).x;
  vec3 rock = mix(vec3(0.04, 0.039, 0.038), vec3(0.085, 0.08, 0.076), r * r2);
  // basalt columns where the cliff is steep
  float steep = 1.0 - smoothstep(0.35, 0.7, n.y);
  if (steep > 0.01) {
    vec3 hx = hexCell(p.xz * 1.1);
    float joint = fract(p.y * (0.35 + 0.25 * hx.z) + hx.x * 7.0);
    float crack = (1.0 - smoothstep(0.0, 0.035, hx.y)) + 0.6 * (1.0 - smoothstep(0.0, 0.025, min(joint, 1.0 - joint)));
    float a = hx.x * 6.28;
    vec3 face = normalize(vec3(cos(a), 0.0, sin(a)));
    n = normalize(mix(n, normalize(n + face * 0.14), steep));
    float streak = noise3(vec3(p.x * 2.0, p.y * 0.08, p.z * 2.0));
    float far = smoothstep(25.0, 140.0, t);
    rock = mix(rock, rock * mix(0.9 + 0.2 * hx.z, 1.0, far) * (0.75 + 0.4 * streak), steep);
    rock *= 1.0 - mix(0.7 * clamp(crack, 0.0, 1.0), 0.25, far) * steep;
    // lichen and salt stains on the columns
    rock = mix(rock, vec3(0.11, 0.11, 0.10), smoothstep(0.65, 0.85, noise3(p * 0.35)) * 0.3 * steep);
  }
  float dry = smoothstep(0.3, 0.8, 0.5 + 0.5 * noised(p.xz * 0.008 + 7.0).x);
  vec3 grass = mix(vec3(0.028, 0.050, 0.018), vec3(0.055, 0.072, 0.03), r);
  grass = mix(grass, vec3(0.10, 0.09, 0.05), dry * 0.35);
  // black volcanic sand, darker and glossy where the waves reach
  vec3 sand = mix(vec3(0.032, 0.031, 0.03), vec3(0.06, 0.057, 0.053), r2);
  float grassAmt = smoothstep(0.72, 0.86, n.y + 0.08 * (r - 0.5));
  vec3 col = mix(rock, grass, grassAmt);
  float beach = 1.0 - smoothstep(3.0, 4.2, p.y + 0.8 * r);
  col = mix(col, sand, beach * smoothstep(0.5, 0.8, n.y));
  wet = (1.0 - smoothstep(0.15, 1.1, p.y + 0.3 * r2)) * beach;
  col *= 1.0 - 0.45 * wet;
  // trail: packed dirt and gravel
  float tr = pathMask(p.xz) * (0.75 + 0.25 * r2);
  col = mix(col, mix(vec3(0.11, 0.09, 0.07), vec3(0.16, 0.14, 0.11), r2), tr * smoothstep(0.6, 0.85, n.y) * (1.0 - beach));
  // the station apron: weathered concrete slabs
  float pad = smoothstep(0.85, 1.0, padMask(p.xz));
  if (pad > 0.0) {
    vec2 g = abs(fract(p.xz / vec2(4.0, 4.0)) - 0.5);
    float seam = 1.0 - smoothstep(0.47, 0.49, max(g.x, g.y));
    vec3 conc = vec3(0.21, 0.205, 0.195) * (0.8 + 0.4 * r2) * (0.6 + 0.4 * seam);
    col = mix(col, conc, pad);
  }
  return col;
}

// the amber lamp over the station door: lights the apron and the bunker front
const vec3 DOOR_LAMP = vec3(0.0, FL + 5.4, -122.2);
vec3 doorLamp(vec3 p, vec3 n) {
  vec3 dl = DOOR_LAMP - p;
  float d2 = dot(dl, dl);
  if (d2 > 1600.0) return vec3(0.0);
  vec3 l = dl * inversesqrt(d2);
  float cone = smoothstep(-0.2, 0.5, dot(-l, normalize(vec3(0.0, -0.8, 0.6))));
  return vec3(1.0, 0.55, 0.15) * 14.0 * max(dot(n, l), 0.0) * cone / (d2 + 1.0);
}


vec3 shadeTerrain(vec3 p, vec3 n, float t, vec3 rd) {
  float wet;
  vec3 alb = terrainAlbedo(p, n, wet, t);
  float cover = 0.0, cshadow = 0.0;
  if (t > TREE_NEAR * 0.75) {
    vec2 fc = forestCover(p, n, t) * smoothstep(TREE_NEAR * 0.75, TREE_NEAR, t);
    cover = fc.x;
    cshadow = fc.y;
    float r = 0.5 + 0.5 * noised(p.xz * 0.05).x;
    alb = mix(alb, mix(vec3(0.020, 0.040, 0.022), vec3(0.04, 0.06, 0.03), r), cover);
  }
  float dif = max(dot(n, uSunDir), 0.0);
  float sh = 1.0;
  if (uSunE.x > 1e-4) sh = softShadow(p + n * 0.3, uSunDir) * cloudShadow(p);
  dif *= sh;
  float mdif = max(dot(n, uMoonDir), 0.0);
  if (mdif > 0.0 && uMoonE.x > 1e-4) mdif *= softShadow(p + n * 0.3, uMoonDir);
  float skyVis = 0.5 + 0.5 * n.y;
  float ao = clamp(0.55 + (p.y - terrain(p.xz + n.xz * 6.0, 6)) * 0.08, 0.3, 1.0);
  if (t < TREE_NEAR * 0.65) {
    vec2 ts = treeShadowAO(p, uMoonE.x > 1e-4 ? uMoonDir : uSunDir);
    dif *= ts.x;
    mdif *= ts.x;
    ao *= ts.y;
  } else {
    float k = (1.0 - 0.85 * cshadow) * mix(1.0, 0.7, cover);
    dif *= k;
    mdif *= k;
    ao *= mix(1.0, 0.8, cover);
  }
  vec3 bounceDir = normalize(vec3(-uSunDir.x, 0.0, -uSunDir.z));
  float bounce = max(dot(n, bounceDir), 0.0) * 0.15;
  vec3 light = uSunE * dif / PI
             + uMoonE * mdif / PI
             + uSkyAmb * skyVis * ao
             + uSunE * max(uSunDir.y, 0.0) * alb * bounce / PI * ao
             + doorLamp(p, n) * ao;
  vec3 col = alb * light;
  // wet sand reflects the sky and the sun
  if (wet > 0.01) {
    vec3 rr = reflect(rd, vec3(0.0, 1.0, 0.0));
    float fres = 0.02 + 0.98 * pow(1.0 - max(-rd.y, 0.0), 5.0);
    vec3 refl = skyColor(p, rr, 6) + moonSky(rr);
    float spec = pow(max(dot(rr, uSunDir), 0.0), 300.0) * 25.0 * sh;
    col += (refl + uSunE * spec) * fres * wet * 0.7;
  }
  return col;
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
// ------------------------------------------------------------- station ----
// The Meridian Array: a concrete bunker in front of the cliff, a corridor
// into the rock and a round domed hall with the storm core in the middle.
// Inside the station box everything (rock, bunker, rooms) is one distance
// field: solid = max(min(rock, bunker), -rooms), plus the fittings.

float ribMask(float z) {  // structural ribs every 3 m along the corridor
  return 1.0 - smoothstep(0.12, 0.2, abs(fract(z / 3.0) - 0.5));
}
float corridorSDF(vec3 p) {
  float rib = ribMask(p.z);
  return sdBox(p - vec3(0.0, FL + 2.2, -146.0), vec3(2.2 - 0.22 * rib, 2.2 - 0.18 * rib, 25.8));
}
float hallSDF(vec3 p) {
  vec3 h = p - vec3(0.0, FL, HALL_Z);
  return max(length(h.xz) - 15.0, max(-h.y, length(h - vec3(0.0, -26.0, 0.0)) - 39.0));
}
float bunkerSDF(vec3 p) {
  vec3 q = p - vec3(0.0, FL + 4.5, -131.5);
  float b = sdBox(q, vec3(13.0, 5.5, 8.5)) - 0.1;
  b = max(b, dot(q - vec3(0.0, 5.5, 6.5), normalize(vec3(0.0, 1.0, 0.8))));   // sloped roof edge
  // two sloped buttresses at the front corners
  vec3 bq = vec3(abs(q.x) - 11.0, q.y, q.z - 8.0);
  float bt = max(sdBox(bq, vec3(1.2, 5.5, 2.2)), dot(bq - vec3(0.0, 5.5, -2.2), normalize(vec3(0.0, 0.7, 1.0))));
  // a slot of narrow windows high on the front
  b = max(b, -sdBox(vec3(abs(q.x) - 7.0, q.y - 2.6, q.z - 8.6), vec3(2.6, 0.25, 0.5)));
  b = min(b, bt);
  // door frame: heavy steel frame around the opening
  vec3 dq = p - vec3(0.0, FL + 2.45, -122.85);
  float frame = max(sdBox(dq, vec3(3.0, 2.85, 0.45)), -sdBox(dq, vec3(2.2, 2.25, 1.0)));
  b = min(b, frame);
  // amber work lamp over the door
  b = min(b, sdBox(p - vec3(0.0, FL + 5.55, -122.55), vec3(0.35, 0.09, 0.14)));
  return b;
}
float rockSDFst(vec3 p) {     // terrain inside the station box
  if (p.z < -152.0) return -2.0;   // deep inside the cliff: always rock
  return (p.y - terrain(p.xz, 6)) * 0.45;
}
float fittings(vec3 p) {
  float d = 1e5;
  if (p.z > -172.0) {
    // ceiling light strips every 6 m and two pipes along the upper corners
    vec3 lq = vec3(p.x, p.y - (FL + 4.33), mod(p.z + 1.5, 6.0) - 3.0);
    d = min(d, sdBox(lq, vec3(0.16, 0.05, 1.1)));
    vec2 pq = vec2(abs(p.x) - 1.8, p.y - (FL + 3.85));
    d = min(d, max(length(pq) - 0.11, abs(p.z + 146.0) - 24.0));
    vec2 pq2 = vec2(abs(p.x) - 1.55, p.y - (FL + 4.05));
    d = min(d, max(length(pq2) - 0.06, abs(p.z + 146.0) - 24.0));
  }
  if (p.z < -169.0) {
    vec3 h = p - vec3(0.0, FL, HALL_Z);
    float rr = length(h.xz);
    // storm core: plinth, glass core, cage bars, rings, ceiling cap
    float plinth = max(rr - 2.4, abs(h.y - 0.4) - 0.4);
    float glass = max(rr - 1.05, abs(h.y - 5.0) - 4.4);
    vec2 bars = polar(h.xz, 6.0, 0.0);
    float cage = max(length(bars - vec2(1.65, 0.0)) - 0.1, abs(h.y - 5.0) - 4.4);
    float ry = mod(h.y + 0.6, 2.2) - 1.1;
    float rings = max(length(vec2(rr - 1.6, ry)) - 0.12, abs(h.y - 5.0) - 4.2);
    float cap = max(rr - 2.2 + 0.25 * smoothstep(9.4, 13.0, h.y), max(9.4 - h.y, h.y - 13.5));
    d = min(d, min(min(plinth, glass), min(min(cage, rings), cap)));
    // pillars (between the lamps)
    vec2 pp = polar(h.xz, 8.0, PI / 8.0);
    d = min(d, max(sdBox2(pp - vec2(13.4, 0.0), vec2(0.45)), h.y - 11.0));
    // catwalk ring at 5 m, railing, beams to the pillars
    d = min(d, max(abs(rr - 10.5) - 0.9, abs(h.y - 5.1) - 0.1));
    d = min(d, length(vec2(rr - 9.7, h.y - 6.1)) - 0.04);
    vec2 pr = polar(h.xz, 32.0, 0.1);
    d = min(d, max(length(pr - vec2(9.7, 0.0)) - 0.035, abs(h.y - 5.65) - 0.45));
    d = min(d, sdBox(vec3(pp.x - 12.4, h.y - 4.85, pp.y), vec3(1.0, 0.12, 0.1)));
    // hanging lamps
    vec2 lp = polar(h.xz, 8.0, 0.0);
    d = min(d, sdBox(vec3(lp.x - 12.3, h.y - 9.3, lp.y), vec3(0.45, 0.07, 0.25)));
    d = min(d, max(length(vec2(lp.x - 12.3, lp.y)) - 0.02, abs(h.y - 9.8) - 0.5));
    // console: pedestal with a slanted top, facing the corridor (+z)
    vec3 cq = p - vec3(0.0, FL, HALL_Z + 4.8);
    float con = sdBox(cq - vec3(0.0, 0.5, 0.0), vec3(0.6, 0.5, 0.25));
    con = min(con, max(sdBox(cq - vec3(0.0, 1.1, 0.05), vec3(0.65, 0.2, 0.35)), dot(cq - vec3(0.0, 1.1, 0.0), normalize(vec3(0.0, 1.0, 0.9))) ));
    d = min(d, con - 0.01);
  }
  return d;
}
float stationMap(vec3 p) {
  float mass = min(rockSDFst(p), bunkerSDF(p));
  float rooms = min(corridorSDF(p), hallSDF(p));
  return min(max(mass, -rooms), fittings(p));
}

// material ids
const int M_TERR = 1, M_CONC_EXT = 2, M_STEEL = 3, M_FLOOR = 4, M_CONC_INT = 5,
          M_LAMP = 6, M_CORE = 7, M_SCREEN = 8, M_HAZARD = 9, M_PAINT = 10, M_GRATE = 11, M_AMBER = 12;

int stationMat(vec3 p) {
  float rock = rockSDFst(p), bunk = bunkerSDF(p);
  float rooms = min(corridorSDF(p), hallSDF(p));
  float fit = fittings(p);
  float wall = max(min(rock, bunk), -rooms);
  if (fit < wall) {
    if (p.z > -172.0) {
      if (p.y > FL + 4.2) return M_LAMP;
      return M_STEEL;
    }
    vec3 h = p - vec3(0.0, FL, HALL_Z);
    float rr = length(h.xz);
    if (rr < 1.12 && h.y > 0.6 && h.y < 9.4) return M_CORE;
    if (rr < 2.6) return M_STEEL;
    vec3 cq = p - vec3(0.0, FL, HALL_Z + 4.8);
    if (abs(cq.x) < 0.7 && abs(cq.z) < 0.5 && h.y < 1.4) return dot(cq - vec3(0.0, 1.1, 0.0), normalize(vec3(0.0, 1.0, 0.9))) > -0.02 && abs(cq.x) < 0.5 && abs(cq.z - 0.05) < 0.2 ? M_SCREEN : M_STEEL;
    vec2 lp = polar(h.xz, 8.0, 0.0);
    if (h.y > 9.15 && h.y < 9.3 && abs(lp.x - 12.3) < 0.5) return M_LAMP;
    if (h.y > 9.0) return M_STEEL;
    if (rr > 12.8) return M_CONC_INT;
    return M_PAINT;
  }
  if (-rooms >= min(rock, bunk) - 0.002) {   // a room surface
    if (p.y < FL + 0.02) return p.z < -170.5 ? M_GRATE : M_FLOOR;
    return M_CONC_INT;
  }
  if (bunk < rock) {
    vec3 dq = p - vec3(0.0, FL + 2.45, -122.85);
    if (sdBox(p - vec3(0.0, FL + 5.55, -122.55), vec3(0.36, 0.1, 0.15)) < 0.002) return p.y < FL + 5.47 ? M_AMBER : M_STEEL;
    if (sdBox(dq, vec3(3.05, 2.9, 0.5)) < 0.0) return M_HAZARD;
    return M_CONC_EXT;
  }
  return M_TERR;
}

vec3 stationNormal(vec3 p) {
  vec2 e = vec2(0.004, 0.0);
  return normalize(vec3(stationMap(p + e.xyy) - stationMap(p - e.xyy),
                        stationMap(p + e.yxy) - stationMap(p - e.yxy),
                        stationMap(p + e.yyx) - stationMap(p - e.yyx)));
}

float castStation(vec3 ro, vec3 rd, float t0, float t1) {
  float t = t0;
  for (int i = 0; i < 140; i++) {
    if (t > t1) return -1.0;
    float d = stationMap(ro + rd * t);
    if (d < 0.0006 * t + 0.002) return t;
    t += d * 0.9;
  }
  return -1.0;
}

// ---------------------------------------------------------- inside light ----
// How much of the inside of the station a point is (0 outside, 1 deep inside)
float indoorness(vec3 p) {
  if (p.x < ST_MIN.x || p.x > ST_MAX.x || p.z < ST_MIN.z || p.y > ST_MAX.y) return 0.0;
  return smoothstep(-122.5, -126.0, p.z);
}
vec3 coreColor() { return vec3(0.45, 0.8, 1.0) * mix(0.03, 1.0, uCore); }

// Diffuse + a little specular from the station's lights, and daylight that
// leaks in through the door. n: normal, v: view direction (to the eye).
vec3 interiorLight(vec3 p, vec3 n, vec3 v, float spec) {
  vec3 L = vec3(0.0);
  // corridor ceiling strips (nearest two)
  if (p.z > -173.0) {
    float zc = floor((p.z + 1.5) / 6.0) * 6.0 + 1.5;
    for (int k = 0; k < 2; k++) {
      vec3 lp = vec3(0.0, FL + 4.25, zc + float(k) * 6.0);
      lp.z = clamp(lp.z, -169.0, -125.0);
      vec3 dl = lp - p;
      float d2 = dot(dl, dl);
      vec3 l = dl * inversesqrt(d2);
      float s = pow(max(dot(n, normalize(l + v)), 0.0), 40.0) * spec;
      L += vec3(1.0, 0.95, 0.86) * 7.0 * (max(dot(n, l), 0.0) + s) / (d2 + 0.5) * (0.25 + 0.75 * max(-l.y, 0.0));
    }
  }
  if (p.z < -165.0) {
    vec3 h = p - vec3(0.0, FL, HALL_Z);
    // hall lamps
    for (int k = 0; k < 8; k++) {
      float a = float(k) * PI / 4.0;
      vec3 lp = vec3(12.3 * cos(-a), 9.1, 12.3 * sin(-a));
      vec3 dl = lp - h;
      float d2 = dot(dl, dl);
      vec3 l = dl * inversesqrt(d2);
      float s = pow(max(dot(n, normalize(l + v)), 0.0), 40.0) * spec;
      L += vec3(1.0, 0.88, 0.72) * 9.0 * (max(dot(n, l), 0.0) + s) / (d2 + 1.0) * (0.1 + 0.9 * max(-l.y, 0.0));
    }
    // the storm core: a line light along its axis
    vec3 cp = vec3(0.0, clamp(h.y, 0.8, 9.2), 0.0);
    vec3 dl = cp - h;
    float d2 = max(dot(dl, dl), 1.2);
    vec3 l = normalize(dl);
    float flick = 0.85 + 0.15 * sin(uTime * 23.0) * sin(uTime * 7.3);
    float s = pow(max(dot(n, normalize(l + v)), 0.0), 60.0) * spec;
    L += coreColor() * 60.0 * flick * (max(dot(n, l), 0.0) * 0.8 + 0.2 + s) / d2;
  }
  // daylight through the door, fading down the corridor
  float depth = max(-122.8 - p.z, 0.0);
  float day = exp(-depth / 7.0);
  L += (uSkyAmb * 0.9 + uSunE * max(uSunDir.y, 0.0) * 0.08) * day * (0.5 + 0.5 * max(n.z, 0.0));
  return L;
}

float stationAO(vec3 p, vec3 n) {
  float ao = 0.0, w = 1.0;
  for (int i = 1; i <= 4; i++) {
    float h = 0.06 + 0.22 * float(i);
    ao += w * (h - stationMap(p + n * h));
    w *= 0.6;
  }
  return clamp(1.0 - 1.4 * ao, 0.15, 1.0);
}

vec3 shadeStation(vec3 p, vec3 rd, float t) {
  int mat = stationMat(p);
  vec3 n = stationNormal(p);
  if (mat == M_TERR) return shadeTerrain(p, terrainNormal(p, t), t, rd);
  vec3 v = -rd;
  float r1 = noise3(p * 1.7), r2 = noise3(p * 9.0);
  vec3 alb; float spec = 0.0; vec3 emit = vec3(0.0);
  if (mat == M_CONC_EXT || mat == M_CONC_INT) {
    alb = (mat == M_CONC_EXT ? vec3(0.30, 0.29, 0.275) : vec3(0.17, 0.165, 0.155)) * (0.75 + 0.35 * r1) * (0.9 + 0.2 * r2);
    // formwork panel seams
    vec2 uvp = abs(n.x) > 0.5 ? p.zy : (abs(n.y) > 0.5 ? p.xz : p.xy);
    vec2 g = abs(fract(uvp / vec2(3.0, 1.5)) - 0.5);
    float seam = max(smoothstep(0.475, 0.495, g.x), smoothstep(0.46, 0.49, g.y));
    alb *= 1.0 - 0.35 * seam;
    if (mat == M_CONC_EXT) {
      // rain streaks and salt stains running down from the roof edge
      float streak = noise3(vec3(p.x * 3.0, p.y * 0.15, p.z * 3.0));
      alb *= mix(0.55, 1.0, smoothstep(0.25, 0.7, streak));
      alb = mix(alb, vec3(0.04, 0.06, 0.03), smoothstep(0.65, 0.9, noise3(p * 0.8)) * smoothstep(FL + 2.0, FL, p.y) * 0.6);
    } else {
      alb *= mix(0.55, 1.0, smoothstep(FL, FL + 0.6, p.y)); // grime near the floor
    }
  } else if (mat == M_HAZARD) {
    float stripe = step(0.5, fract((p.x + p.y) * 1.25));
    alb = mix(vec3(0.03), vec3(0.55, 0.38, 0.03), stripe) * (0.7 + 0.4 * r2);
    alb *= 1.0 - 0.5 * smoothstep(0.55, 0.8, r1);   // chipped paint
    spec = 0.3;
  } else if (mat == M_FLOOR) {
    vec2 g = abs(fract(p.xz / 1.0) - 0.5);
    alb = vec3(0.12, 0.12, 0.115) * (0.8 + 0.4 * r2) * (1.0 - 0.4 * smoothstep(0.46, 0.49, max(g.x, g.y)));
    alb = mix(alb, vec3(0.5, 0.36, 0.03), (1.0 - smoothstep(1.75, 1.8, abs(p.x))) * smoothstep(1.6, 1.65, abs(p.x)));
    spec = 0.4;
  } else if (mat == M_GRATE) {
    vec2 g = abs(fract(p.xz * 7.0) - 0.5);
    float hole = mix(smoothstep(0.3, 0.38, max(g.x, g.y)), 0.45, smoothstep(4.0, 14.0, t));
    alb = mix(vec3(0.012), vec3(0.11, 0.11, 0.105), hole) * (0.8 + 0.4 * r1);
    spec = 0.5 * hole;
  } else if (mat == M_STEEL) {
    alb = vec3(0.10, 0.105, 0.11) * (0.8 + 0.4 * r2);
    spec = 1.0;
  } else if (mat == M_PAINT) {
    alb = vec3(0.32, 0.33, 0.33) * (0.8 + 0.3 * r1);
    spec = 0.5;
  } else if (mat == M_LAMP) {
    alb = vec3(0.1);
    emit = vec3(1.0, 0.94, 0.85) * 14.0;
  } else if (mat == M_AMBER) {
    alb = vec3(0.1);
    emit = vec3(1.0, 0.55, 0.15) * 16.0;
  } else if (mat == M_SCREEN) {
    vec3 cq = p - vec3(0.0, FL, HALL_Z + 4.8);
    float lines = 0.7 + 0.3 * step(0.5, fract(cq.y * 60.0));
    float bar = step(cq.x * 0.5 + 0.5, uCore) ;
    alb = vec3(0.02);
    emit = mix(vec3(0.1, 0.9, 0.5), vec3(1.0, 0.12, 0.04), uCore) * 1.2 * lines;
    emit *= 0.6 + 0.4 * bar;
  } else { // M_CORE: hot glowing plasma behind glass
    float swirl = noise3(vec3(p.xz * 2.0, p.y * 1.3 - uTime * 3.0));
    float band = 0.6 + 0.4 * sin(p.y * 6.0 - uTime * 9.0);
    alb = vec3(0.02);
    emit = coreColor() * (10.0 + 26.0 * swirl * band);
    spec = 1.0;
  }
  float io = indoorness(p);
  float ao = stationAO(p, n);
  vec3 col = vec3(0.0);
  if (io > 0.0) col += alb * interiorLight(p, n, v, spec) * ao * io / PI * 3.0;
  if (io < 1.0) {
    // outside: sun, sky
    float sh = 1.0;
    if (uSunE.x > 1e-4) sh = softShadow(p + n * 0.05, uSunDir) * cloudShadow(p);
    float dif = max(dot(n, uSunDir), 0.0) * sh;
    float s = pow(max(dot(n, normalize(uSunDir + v)), 0.0), 50.0) * spec * sh;
    vec3 light = uSunE * (dif + s * 0.5) / PI + uMoonE * max(dot(n, uMoonDir), 0.0) / PI
               + uSkyAmb * (0.55 + 0.45 * n.y) * ao + doorLamp(p + n * 0.05, n) * ao;
    col += alb * light * (1.0 - io);
  }
  return col + emit;
}

// ---------------------------------------------------------------- masts ----
// Lattice antenna masts of the Array on the cliff top, with red beacons.
float mastSDF(vec3 q, float H, out float mat) {
  mat = 0.0;
  float w = mix(1.1, 0.35, clamp(q.y / H, 0.0, 1.0));
  vec2 a = abs(q.xz) - w;
  float legs = max(length(a) - 0.07, max(-q.y, q.y - H));
  // X braces on each face, every 2.5 m
  float yy = mod(q.y, 2.5) - 1.25;
  vec2 f = vec2(max(abs(q.x), abs(q.z)), 0.0);
  float face = abs(f.x - w);
  float along = abs(q.x) > abs(q.z) ? q.z : q.x;
  float diag = abs(abs(along) - abs(yy) * w / 1.25) * 0.7;
  float brace = max(max(face, diag) - 0.04, max(-q.y, q.y - H));
  float d = min(legs, brace);
  // platform + dish at the top
  vec3 tq = q - vec3(0.0, H, 0.0);
  float dish = max(abs(length(tq - vec3(0.0, 0.0, 2.2)) - 2.2) - 0.03, tq.z - 0.6);
  dish = max(dish, length(tq.xy) - 1.3);
  d = min(d, dish);
  float beacon = length(tq - vec3(0.0, 1.5, 0.0)) - 0.18;
  float pole = max(length(tq.xz) - 0.05, abs(tq.y - 0.75) - 0.75);
  d = min(d, pole);
  if (beacon < d) { mat = 1.0; d = beacon; }
  return d;
}
float castMasts(vec3 ro, vec3 rd, float tmax, out int which, out float mat) {
  float best = -1.0;
  which = -1;
  for (int k = 0; k < 3; k++) {
    vec3 b = uMast[k].xyz;
    float H = uMast[k].w;
    vec2 hb = boxHit(ro, rd, b - vec3(2.6, 0.5, 2.6), b + vec3(2.6, H + 2.0, 2.6));
    if (hb.x > hb.y || hb.y < 0.0) continue;
    float t = max(hb.x, 0.0), t1 = min(hb.y, best > 0.0 ? best : tmax);
    for (int i = 0; i < 48; i++) {
      if (t > t1) break;
      float m;
      float d = mastSDF(ro + rd * t - b, H, m);
      if (d < 0.0008 * t + 0.005) { best = t; which = k; mat = m; break; }
      t += max(d * 0.8, 0.02);
    }
  }
  return best;
}
vec3 shadeMast(vec3 p, vec3 rd, int k, float mat) {
  vec3 q = p - uMast[k].xyz;
  float H = uMast[k].w, m;
  vec2 e = vec2(0.005, 0.0);
  vec3 n = normalize(vec3(mastSDF(q + e.xyy, H, m) - mastSDF(q - e.xyy, H, m),
                          mastSDF(q + e.yxy, H, m) - mastSDF(q - e.yxy, H, m),
                          mastSDF(q + e.yyx, H, m) - mastSDF(q - e.yyx, H, m)));
  float blink = step(0.5, fract(uTime * 0.6 + float(k) * 0.33));
  if (mat > 0.5) return vec3(1.0, 0.08, 0.03) * (0.6 + 30.0 * blink);
  // red and white bands, rusty
  vec3 alb = mix(vec3(0.5, 0.06, 0.03), vec3(0.55), step(0.5, fract(q.y / 6.0))) * (0.6 + 0.5 * noise3(p * 6.0));
  float sh = uSunE.x > 1e-4 ? softShadow(p + n * 0.05, uSunDir) * cloudShadow(p) : 0.0;
  vec3 light = uSunE * max(dot(n, uSunDir), 0.0) * sh / PI + uSkyAmb * (0.55 + 0.45 * n.y)
             + uMoonE * max(dot(n, uMoonDir), 0.0) / PI;
  return alb * light;
}

// ---------------------------------------------------------------- drones ----
// "Shrike": a hovering repair drone. Round hull, one glowing eye, three
// swept arms with ducted rotors. Local space: facing -z, up +y.
float droneSDF(vec3 q, out float mat) {
  float body = (length(q * vec3(1.0, 1.3, 1.0)) - 0.34) / 1.3;
  body = max(body, -(length(q - vec3(0.0, 0.0, -0.42)) - 0.17));     // eye socket
  float eye = length(q - vec3(0.0, 0.0, -0.3)) - 0.1;
  float band = max(abs(length(q.xz) - 0.33) - 0.03, abs(q.y) - 0.025);
  // three arms with rotor rings
  vec2 pa = polar(q.xz, 3.0, PI / 2.0);
  vec3 aq = vec3(pa.x, q.y, pa.y);
  float arm = sdCapsule(aq, vec3(0.25, 0.0, 0.0), vec3(0.62, 0.05, 0.0), 0.045);
  vec3 rq = aq - vec3(0.72, 0.06, 0.0);
  float ring = length(vec2(length(rq.xz) - 0.2, rq.y)) - 0.03;
  float hub = length(rq) - 0.05;
  float blade = max(sdBox(vec3(rq.x, rq.y - 0.01, rq.z), vec3(0.19, 0.006, 0.025)), length(rq.xz) - 0.19);
  float sensor = sdCapsule(q, vec3(0.0, -0.3, 0.05), vec3(0.0, -0.45, 0.1), 0.025);
  float dark = min(min(min(arm, ring), min(hub, blade)), min(band, sensor));
  float d = min(body, dark);
  mat = body < dark ? 0.0 : 1.0;
  if (eye < d) { d = eye; mat = 2.0; }
  return d;
}
mat3 droneRot(int k) {
  float y = uDroneB[k].x, ti = uDroneB[k].y;
  float cy = cos(y), sy = sin(y), ct = cos(ti), st = sin(ti);
  // world -> local: yaw then a little roll/tilt
  return mat3(1.0, 0.0, 0.0, 0.0, ct, -st, 0.0, st, ct) * mat3(cy, 0.0, sy, 0.0, 1.0, 0.0, -sy, 0.0, cy);
}
float castDrones(vec3 ro, vec3 rd, float tmax, out int which, out float mat) {
  float best = tmax;
  which = -1;
  for (int k = 0; k < ${MAX_DRONES}; k++) {
    if (uDrone[k].w < 0.5) continue;
    vec2 sh = sphereHit(ro, rd, uDrone[k].xyz, 1.0);
    if (sh.y < 0.0 || sh.x > best) continue;
    mat3 R = droneRot(k);
    vec3 lro = R * (ro - uDrone[k].xyz), lrd = R * rd;
    float t = max(sh.x, 0.0);
    for (int i = 0; i < 40; i++) {
      if (t > sh.y) break;
      float m;
      float d = droneSDF(lro + lrd * t, m);
      if (d < 0.0005 * t + 0.001) { if (t < best) { best = t; which = k; mat = m; } break; }
      t += d;
    }
  }
  return which >= 0 ? best : -1.0;
}
vec3 shadeDrone(vec3 p, vec3 rd, int k, float mat) {
  mat3 R = droneRot(k);
  vec3 q = R * (p - uDrone[k].xyz);
  float m;
  vec2 e = vec2(0.002, 0.0);
  vec3 nl = normalize(vec3(droneSDF(q + e.xyy, m) - droneSDF(q - e.xyy, m),
                           droneSDF(q + e.yxy, m) - droneSDF(q - e.yxy, m),
                           droneSDF(q + e.yyx, m) - droneSDF(q - e.yyx, m)));
  vec3 n = transpose(R) * nl;
  vec3 v = -rd;
  float flash = uDroneB[k].z;
  if (mat > 1.5) return vec3(1.0, 0.18, 0.04) * (18.0 + 10.0 * sin(uTime * 9.0)) + vec3(4.0) * flash;
  vec3 alb;
  float spec;
  if (mat < 0.5) {
    // off-white painted hull with panel lines, scuffs and a red stripe
    alb = vec3(0.62, 0.62, 0.6);
    float panel = smoothstep(0.012, 0.0, abs(q.y - 0.12)) + smoothstep(0.012, 0.0, abs(q.x));
    alb *= 1.0 - 0.6 * clamp(panel, 0.0, 1.0);
    alb = mix(alb, vec3(0.45, 0.05, 0.03), smoothstep(0.03, 0.02, abs(q.y + 0.1)) * step(0.0, q.z));
    alb *= 0.75 + 0.3 * noise3(q * 30.0);
    alb = mix(alb, vec3(0.08, 0.07, 0.06), smoothstep(0.6, 0.85, noise3(q * 12.0 + float(k))) * 0.7);
    spec = 0.5;
  } else {
    alb = vec3(0.05, 0.05, 0.055);
    spec = 1.0;
  }
  float io = indoorness(p);
  float ao = clamp(0.5 + 0.5 * droneSDF(q + nl * 0.08, m) / 0.08, 0.3, 1.0);
  vec3 col = vec3(0.0);
  if (io > 0.0) col += alb * interiorLight(p, n, v, spec) * ao * io / PI * 3.0;
  if (io < 1.0) {
    float sh = uSunE.x > 1e-4 ? softShadow(p + n * 0.02, uSunDir) * cloudShadow(p) : 0.0;
    float dif = max(dot(n, uSunDir), 0.0) * sh;
    float s = pow(max(dot(n, normalize(uSunDir + v)), 0.0), 60.0) * spec * sh;
    col += alb * (uSunE * (dif + s) / PI + uSkyAmb * (0.55 + 0.45 * n.y) * ao
                  + uMoonE * max(dot(n, uMoonDir), 0.0) / PI + doorLamp(p, n)) * (1.0 - io);
  }
  // the eye throws red light on the hull around it, the hit flash goes white
  col += vec3(1.0, 0.2, 0.05) * 0.4 * smoothstep(-0.1, -0.35, q.z) * smoothstep(0.3, 0.1, length(q.xy));
  return col + vec3(3.0, 2.6, 2.2) * flash;
}

// --------------------------------------------------------------- the gun ----
// A compact rail carbine in camera space (x right, y up, -z forward).
float chamfer(vec3 q, vec3 b, float c) {   // box with 45-degree bevelled long edges
  float d = sdBox(q, b);
  return max(d, (abs(q.x) + abs(q.y) - (b.x + b.y - c)) * 0.7071);
}
float gunSDF(vec3 q, out float mat) {
  // upper receiver with a top rail
  float recv = chamfer(q - vec3(0.0, 0.0, -0.12), vec3(0.027, 0.036, 0.14), 0.018);
  float rail = sdBox(q - vec3(0.0, 0.04, -0.13), vec3(0.011, 0.006, 0.12));
  float ry = mod(q.z, 0.012) - 0.006;
  rail = max(rail, -sdBox(vec3(q.x, q.y - 0.046, ry), vec3(0.02, 0.003, 0.002)));
  // lower receiver and magwell
  float lower = chamfer(q - vec3(0.0, -0.048, -0.07), vec3(0.023, 0.022, 0.09), 0.01);
  // handguard with vent slots
  float hg = chamfer(q - vec3(0.0, -0.004, -0.36), vec3(0.03, 0.033, 0.1), 0.02);
  float vz = mod(q.z + 0.36, 0.04) - 0.02;
  hg = max(hg, -sdBox(vec3(abs(q.x) - 0.03, q.y + 0.004, vz), vec3(0.008, 0.014, 0.009)));
  // barrel and muzzle brake
  float barrel = max(length(q.xy - vec2(0.0, 0.002)) - 0.01, abs(q.z + 0.5) - 0.05);
  float brake = chamfer(q - vec3(0.0, 0.002, -0.565), vec3(0.015, 0.015, 0.02), 0.008);
  // energy cell (magazine), grip and stock
  vec3 cq = q - vec3(0.0, -0.1, -0.1);
  cq.yz = mat2(cos(0.25), -sin(0.25), sin(0.25), cos(0.25)) * cq.yz;
  float cell = chamfer(cq, vec3(0.017, 0.05, 0.028), 0.008);
  vec3 gq = q - vec3(0.0, -0.085, 0.03);
  gq.yz = mat2(cos(-0.35), -sin(-0.35), sin(-0.35), cos(-0.35)) * gq.yz;
  float grip = chamfer(gq, vec3(0.017, 0.05, 0.022), 0.01);
  float stock = chamfer(q - vec3(0.0, -0.012, 0.12), vec3(0.019, 0.03, 0.07), 0.012);
  // compact optic on the rail
  float optic = chamfer(q - vec3(0.0, 0.065, -0.11), vec3(0.016, 0.018, 0.035), 0.008);
  optic = min(optic, max(length(q.xy - vec2(0.0, 0.066)) - 0.017, abs(q.z + 0.15) - 0.008));
  float polymer = min(min(lower, hg), min(min(cell, grip), stock));
  polymer = min(polymer, min(recv, optic));
  float metal = min(min(rail, barrel), brake);
  float d = min(polymer, metal);
  mat = metal < polymer ? 1.0 : 0.0;
  // glowing parts: a strip along each side of the handguard, the cell window, the lens
  float strip = sdBox(vec3(abs(q.x) - 0.0305, q.y - 0.014, q.z + 0.36), vec3(0.0015, 0.0025, 0.085));
  float win = sdBox(vec3(abs(cq.x) - 0.017, cq.y, cq.z), vec3(0.0015, 0.03, 0.008));
  float lens = max(length(q.xy - vec2(0.0, 0.066)) - 0.012, abs(q.z + 0.158) - 0.002);
  if (min(min(strip, win), lens) < 0.0012) mat = 2.0;
  return d;
}
vec3 gunOffset() {
  float b = uGun.w;
  return vec3(0.125 + 0.004 * sin(b), -0.15 + 0.005 * abs(cos(b)), -0.2 + 0.035 * uGun.y);
}
mat3 gunRot() {
  float a = -0.05, p = 0.02 + 0.1 * uGun.y;   // aim in slightly, kick up with recoil
  mat3 ry = mat3(cos(a), 0.0, sin(a), 0.0, 1.0, 0.0, -sin(a), 0.0, cos(a));
  mat3 rx = mat3(1.0, 0.0, 0.0, 0.0, cos(p), sin(p), 0.0, -sin(p), cos(p));
  return rx * ry;
}
bool castGun(vec3 rdv, out vec3 col) {
  col = vec3(0.0);
  if (uGun.x < 0.5) return false;
  vec3 o = gunOffset();
  mat3 R = gunRot();
  vec3 lro = R * (-o), lrd = R * rdv;
  vec2 hb = boxHit(lro, lrd, vec3(-0.05, -0.17, -0.6), vec3(0.05, 0.095, 0.2));
  if (hb.x > hb.y || hb.y < 0.0) return false;
  float t = max(hb.x, 0.0);
  float mat = 0.0;
  bool hit = false;
  for (int i = 0; i < 48; i++) {
    if (t > hb.y) break;
    float d = gunSDF(lro + lrd * t, mat);
    if (d < 0.0004) { hit = true; break; }
    t += d;
  }
  if (!hit) return false;
  vec3 q = lro + lrd * t;
  float m;
  vec2 e = vec2(0.0006, 0.0);
  vec3 nl = normalize(vec3(gunSDF(q + e.xyy, m) - gunSDF(q - e.xyy, m),
                           gunSDF(q + e.yxy, m) - gunSDF(q - e.yxy, m),
                           gunSDF(q + e.yyx, m) - gunSDF(q - e.yyx, m)));
  vec3 n = uCamRot * (transpose(R) * nl);   // to world space
  vec3 rdw = uCamRot * rdv;
  vec3 v = -rdw;
  if (mat > 1.5) { col = vec3(0.3, 0.85, 1.0) * (4.0 + 6.0 * uGun.z); return true; }
  vec3 alb = mat > 0.5 ? vec3(0.045, 0.047, 0.052) : vec3(0.022, 0.023, 0.021);
  alb *= 0.85 + 0.3 * noise3(q * 160.0);
  alb *= 1.0 - 0.35 * smoothstep(0.3, 1.0, noise3(q * 40.0 + 5.0));
  float spec = mat > 0.5 ? 1.0 : 0.35;
  float ao = clamp(0.5 + 0.5 * gunSDF(q + nl * 0.01, m) / 0.01, 0.3, 1.0);
  vec3 p = uCamPos;
  vec3 light = vec3(0.0);
  float io = uGunLight.y;
  if (io > 0.0) light += interiorLight(p + vec3(0.0, -0.3, 0.0), n, v, spec) * io * 3.0 / PI * ao;
  float sh = uGunLight.x;
  float dif = max(dot(n, uSunDir), 0.0) * sh;
  float s = pow(max(dot(n, normalize(uSunDir + v)), 0.0), 40.0) * spec * sh * 0.12;
  light += (uSunE * (dif + s) / PI + uSkyAmb * (0.5 + 0.5 * n.y) * ao) * (1.0 - io);
  col = alb * light;
  float fr = pow(1.0 - max(dot(n, v), 0.0), 4.0);
  col += (uSkyAmb * (1.0 - io) + vec3(0.1) * io) * fr * spec * 0.08 * ao;
  col += vec3(0.3, 0.85, 1.0) * 0.05 * uGun.z * ao;   // muzzle flash lights the gun
  return true;
}

// ------------------------------------------------------------- effects ----
// glow of a point light at distance d from the ray (px: pixel size there)
float glowAt(vec3 ro, vec3 rd, vec3 c, float tEnd, float r, out float tc) {
  tc = dot(c - ro, rd);
  if (tc < 0.0 || tc > tEnd + r) return 0.0;
  float d2 = dot(c - ro, c - ro) - tc * tc;
  float px = tc * 2.0 * uTanHalfFov / uRes.y;
  float rr = r * r + px * px;
  return exp(-d2 / rr) + 0.05 * rr / (d2 + rr);
}
// distance from the ray to a segment a-b
float segGlow(vec3 ro, vec3 rd, vec3 a, vec3 b, float tEnd, float r) {
  vec3 ba = b - a, oa = a - ro;
  float L = length(ba);
  vec3 u = ba / max(L, 1e-4);
  float rdu = dot(rd, u);
  float den = 1.0 - rdu * rdu;
  float s = den < 1e-5 ? 0.0 : (dot(oa, rd) * rdu - dot(oa, u)) / den;
  s = clamp(s, 0.0, L);
  vec3 q = a + u * s;
  float t = dot(q - ro, rd);
  if (t < 0.0 || t > tEnd) return 0.0;
  float d2 = dot(q - ro, q - ro) - t * t;
  float px = t * 2.0 * uTanHalfFov / uRes.y;
  float rr = r * r + px * px;
  return exp(-d2 / rr) + 0.1 * rr / (d2 + rr);
}
vec3 effects(vec3 ro, vec3 rd, float tEnd, vec3 col) {
  float tc;
  // enemy energy bolts
  for (int k = 0; k < ${MAX_BOLTS}; k++) {
    if (uBolt[k].w < 0.5) continue;
    col += vec3(1.0, 0.25, 0.06) * 40.0 * glowAt(ro, rd, uBolt[k].xyz, tEnd, 0.07, tc);
  }
  // exploding drones: a turbulent fireball that cools into a puff of smoke
  for (int k = 0; k < ${MAX_DRONES}; k++) {
    float x = uDroneB[k].w;
    if (x <= 0.0) continue;
    vec3 c = uDrone[k].xyz;
    float R = 0.5 + 2.4 * sqrt(x);
    vec2 sh = sphereHit(ro, rd, c, R * 1.3);
    if (sh.y < 0.0 || sh.x > tEnd) continue;
    // a few samples through the ball
    float fire = 0.0, smoke = 0.0;
    float t0 = max(sh.x, 0.0), t1 = min(sh.y, tEnd);
    for (int i = 0; i < 6; i++) {
      float t = mix(t0, t1, (float(i) + 0.5) / 6.0);
      vec3 q = ro + rd * t - c;
      float n = noise3(q * (2.2 / R) + float(k) * 7.0 + vec3(0.0, -uTime * 2.0, 0.0)) + 0.5 * noise3(q * (5.0 / R) + 3.0);
      float dens = smoothstep(R, R * 0.25, length(q) + (n - 0.75) * R * 0.7) * (t1 - t0) / 6.0;
      fire += dens * (1.0 - smoothstep(0.0, R * 0.9, length(q)));
      smoke += dens;
    }
    float heat = (1.0 - x) * (1.0 - x);
    vec3 fcol = mix(vec3(1.0, 0.6, 0.25), vec3(1.0, 0.22, 0.03), sqrt(x));
    float sm = clamp(smoke * 0.9 * smoothstep(0.15, 0.6, x) / R, 0.0, 0.85);
    vec3 smokeL = (uSunE * max(uSunDir.y, 0.0) / PI + uSkyAmb) * 0.05 * (1.0 - indoorness(c)) + vec3(0.02) * indoorness(c);
    col = mix(col, smokeL, sm);
    col += fcol * 9.0 * heat * fire / R;
  }
  // our shot: a cyan beam and a spark where it hits
  if (uTracerA.w > 0.0) {
    col += vec3(0.35, 0.85, 1.0) * 12.0 * uTracerA.w * segGlow(ro, rd, uTracerA.xyz, uTracerB, tEnd + 0.05, 0.012);
    col += vec3(0.6, 0.9, 1.0) * 25.0 * uTracerA.w * glowAt(ro, rd, uTracerB, tEnd + 0.2, 0.08, tc);
  }
  // the core glows in the dusty air of the hall
  if (indoorness(ro) > 0.0 || ro.z < -120.0) {
    vec3 c = vec3(0.0, FL + 5.0, HALL_Z);
    float t = clamp(dot(c - ro, rd), 0.0, tEnd);
    vec3 q = ro + rd * t - c;
    float d2 = dot(q.xz, q.xz) + 0.15 * q.y * q.y;
    if (ro.z < -165.0 || t > 0.0) col += coreColor() * 0.5 * smoothstep(-160.0, -175.0, ro.z + rd.z * t) / (d2 * 0.15 + 1.0);
  }
  return col;
}

// ---------------------------------------------------------------- main ----
vec3 acesFilm(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

vec3 renderScene(vec3 ro, vec3 rd) {
  float tw = rd.y < 0.0 ? (WATER_LEVEL - ro.y) / rd.y : -1.0;
  float tmax = tw > 0.0 ? min(MAX_DIST, tw + 40.0) : MAX_DIST;

  // terrain, and the station where the ray crosses its box
  vec2 bx = boxHit(ro, rd, ST_MIN, ST_MAX);
  bool box = bx.x < bx.y && bx.y > 0.0;
  bool camIn = box && bx.x < 0.0;
  vec3 can = vec3(-1.0);
  float t = -1.0;
  bool st = false;
  if (!camIn) t = castTerrain(ro, rd, 0.1, tmax, can);
  if (box && (t < 0.0 || t > bx.x)) {
    float ts = castStation(ro, rd, max(bx.x, 0.0), bx.y);
    if (ts > 0.0) { t = ts; st = true; }
    else if (camIn || t > 0.0) t = castTerrain(ro, rd, bx.y, tmax, can);
  }
  if (st && tw > 0.0 && tw < t) st = false;

  // trees and rocks in front of the ground
  Tree tree;
  float tmat = 0.0, tt = -1.0;
  float tGround = t > 0.0 ? t : TREE_NEAR;
  if (can.x >= 0.0) tt = castTrees(ro, rd, can.x, can.y > 0.0 ? can.y : tGround, tree, tmat);
  if (tt < 0.0 && can.z > 0.0) tt = castTrees(ro, rd, can.z, tGround, tree, tmat);

  float tNear = 1e9;
  if (t > 0.0) tNear = t;
  if (tw > 0.0) tNear = min(tNear, tw);
  if (tt > 0.0) tNear = min(tNear, tt);

  int mk = -1; float mmat = 0.0, tm = -1.0;
  if (!camIn) tm = castMasts(ro, rd, min(tNear, 3000.0), mk, mmat);
  if (tm > 0.0) tNear = tm;
  int dk = -1; float dmat = 0.0;
  float td = castDrones(ro, rd, min(tNear, 600.0), dk, dmat);
  if (td > 0.0) tNear = td;

  vec3 col;
  float tEnd = tNear;
  bool sky = false;
  if (td > 0.0) {
    col = shadeDrone(ro + rd * td, rd, dk, dmat);
  } else if (tm > 0.0) {
    col = shadeMast(ro + rd * tm, rd, mk, mmat);
  } else if (tt > 0.0 && tt <= tNear) {
    col = shadeTree(ro + rd * tt, rd, tree, tmat);
  } else if (tw > 0.0 && tw <= tNear) {
    // --- sea: reflection, deep colour, the sea floor in the shallows, surf
    vec3 p = ro + rd * tw;
    vec3 n = waterNormal(p.xz, tw);
    float fres = 0.02 + 0.98 * pow(1.0 - max(dot(n, -rd), 0.0), 5.0);
    vec3 rr = reflect(rd, n);
    rr.y = abs(rr.y);
    vec3 refl = skyColor(p, rr, 8) + moonSky(rr);
    float spec = pow(max(dot(rr, uSunDir), 0.0), 900.0) * 60.0;
    float mspec = pow(max(dot(rr, uMoonDir), 0.0), 700.0) * 60.0;
    vec3 deep = vec3(0.004, 0.018, 0.024) * (uSunE * max(uSunDir.y, 0.0) / PI + uSkyAmb);
    vec3 under = deep;
    float depth = 40.0;
    if (t > 0.0) {
      vec3 pt = ro + rd * t;
      depth = WATER_LEVEL - pt.y;
      vec3 nt = terrainNormal(pt, t);
      vec3 absorb = exp(-(t - tw) * vec3(0.45, 0.09, 0.06));
      under = shadeTerrain(pt, nt, t, rd) * absorb + deep * (1.0 - absorb);
    }
    col = mix(under, refl, fres) + (uSunE * spec * cloudShadow(p) + uMoonE * mspec) * fres;
    // surf: white foam where the water is shallow, moving with the waves
    float wave = 0.5 + 0.5 * sin(depth * 4.0 - uTime * 1.3 + noised(p.xz * 0.1).x * 3.0);
    float foam = (1.0 - smoothstep(0.0, 1.3, depth)) * smoothstep(0.35, 0.9, wave * (0.6 + 0.6 * noise3(vec3(p.xz * 0.8, uTime * 0.3))));
    vec3 foamL = uSunE * max(uSunDir.y, 0.0) / PI * cloudShadow(p) + uSkyAmb;
    col = mix(col, vec3(0.75) * foamL, foam * 0.85);
  } else if (t > 0.0) {
    vec3 p = ro + rd * t;
    if (st) col = shadeStation(p, rd, t);
    else col = shadeTerrain(p, terrainNormal(p, t), t, rd);
  } else {
    sky = true;
    tEnd = 1e9;
    vec3 scat, trans;
    atmosphere(ro.y, rd, 1e9, 16, scat, trans);
    float disk = smoothstep(0.99996, 0.99999, dot(rd, uSunDir));
    col = scat + trans * SUN_I * 4000.0 * disk;
    col += vec3(0.0006, 0.0009, 0.0018);
    vec3 msky = moonSky(rd);
    col += msky + moonDisk(rd, trans);
    if (uNight > 0.0) col += nightSky(rd) * trans * uNight * uNight;
    vec4 cl = marchClouds(ro, rd, 1e9, scat + msky);
    col = col * cl.w + cl.xyz;
  }

  if (!sky && !camIn) {
    vec3 scat, trans;
    atmosphere(ro.y, rd, tEnd, 12, scat, trans);
    col = col * trans + scat + moonSky(rd) * (1.0 - trans.z);
  }
  return effects(ro, rd, tEnd, col);
}

void main() {
  vec2 uv = (2.0 * gl_FragCoord.xy - uRes) / uRes.y;
  vec3 rdv = normalize(vec3(uv * uTanHalfFov, -1.0));
  vec3 ro = uCamPos;
  vec3 rd = normalize(uCamRot * rdv);

  vec3 col;
  if (!castGun(rdv, col)) col = renderScene(ro, rd);

  // muzzle flash
  if (uGun.z > 0.0 && uGun.x > 0.5) {
    vec3 mv = gunOffset() + transpose(gunRot()) * vec3(0.0, 0.002, -0.59);
    float tc = dot(mv, rdv);
    float d2 = max(dot(mv, mv) - tc * tc, 0.0);
    col += vec3(0.4, 0.85, 1.0) * uGun.z * (8.0 * exp(-d2 / 0.00025) + 0.6 * exp(-d2 / 0.004));
  }

  float lumN = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(col, lumN * vec3(0.5, 0.74, 1.3), 0.5 * uNight);
  col = acesFilm(col * uExposure);
  col = pow(col, vec3(1.0 / 2.2));
  col *= 1.0 - 0.25 * pow(length(uv) * 0.6, 2.5);   // lens vignette
  col += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
  fragColor = vec4(col, 1.0);
}`;
