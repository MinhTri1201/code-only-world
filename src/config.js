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

// Format a JS number as a GLSL float literal.
export const glf = (v) => {
  const s = String(v);
  return /[.eE]/.test(s) ? s : s + '.0';
};
export const glv3 = (a) => `vec3(${a.map(glf).join(', ')})`;
