// Shared world constants. The GLSL shader and the JS mirror (terrain.js,
// atmosphere.js) both read from here, so they can never drift apart.

export const WORLD = {
  waterLevel: -12.0,     // metres
  terrainScale: 0.003,   // 1 / feature size in metres (~330 m hills)
  terrainHeight: 120.0,  // vertical scale in metres
  maxDist: 12000.0,      // furthest terrain distance we raymarch
  eyeHeight: 1.7,
};

// Physically based single-scattering atmosphere (Rayleigh + Mie), in metres.
export const ATMO = {
  earthRadius: 6360e3,
  atmoRadius: 6460e3,
  betaR: [5.8e-6, 13.5e-6, 33.1e-6], // Rayleigh scattering coefficients (RGB)
  betaM: 21e-6,                      // Mie scattering coefficient (haze)
  hR: 7994.0,                        // Rayleigh scale height
  hM: 1200.0,                        // Mie scale height
  mieG: 0.76,                        // Mie anisotropy (forward glow around the sun)
  sunIntensity: 22.0,
};

// Volumetric cumulus layer (metres). Raymarched in the shader; the CPU only
// needs the base height to get the (redder, longer-lasting) sunlight up there.
export const CLOUDS = {
  bottom: 1500.0,        // cloud base
  top: 3300.0,           // tallest tops
  maxDist: 28000.0,      // stop marching clouds this far away
  coverage: 0.52,        // 0 = clear sky, 1 = overcast
  extinction: 0.016,     // per metre at density 1
  wind: [7.0, 2.5],      // m/s
};

// Full moon. Real moonlight is ~400 000x dimmer than sunlight; like the eye
// at night (and film "day for night"), it is boosted and tinted blue.
export const MOON = {
  intensity: 0.42,              // irradiance at the zenith (sun is ~20)
  tint: [0.58, 0.72, 1.0],      // bluish, as night vision sees it
  radius: 0.0095,               // angular radius in radians (~2x real)
};

// Procedural trees: one possible tree per grid cell, only on gentle grassy
// slopes inside noise-shaped forest patches. Real 3D (SDF) trees up close,
// crown "dots" painted on the ground further out, then just a forest tint.
export const TREES = {
  cell: 10.0,        // metres per grid cell (max one tree each)
  near: 320.0,       // 3D trees up to this distance
  maxHeight: 17.0,
};

// Format a JS number as a GLSL float literal.
export const glf = (v) => {
  const s = String(v);
  return /[.eE]/.test(s) ? s : s + '.0';
};
export const glv3 = (a) => `vec3(${a.map(glf).join(', ')})`;
