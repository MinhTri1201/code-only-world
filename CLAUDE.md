# Code-Only World — notes for Claude

A realistic 3D world that runs in a web browser and is made **only from code**:
no 3D models, no textures, no images, no downloaded assets. Terrain, water,
sky, sunlight and every material are math in a GLSL fragment shader
(raymarching + procedural noise + physically based atmosphere).

The owner experiments with this from **cloud sessions** (no local screen), so
every change must be verifiable headlessly — see "Seeing your work" below.

## Hard rules

1. **No asset files.** No .glb/.gltf/.obj/.fbx, no .png/.jpg textures, no
   HDRIs, no fonts, no CDN 3D libraries. If something needs detail, generate it
   with noise, SDFs or math. (Screenshots in `shots/` are output, not assets.)
2. **No build step.** Plain ES modules served as static files. It must work by
   opening the GitHub Pages URL. Don't add bundlers/frameworks.
3. **WebGL2** is the baseline (works on phones). WebGPU is allowed only as an
   optional path with a WebGL2 fallback.
4. **Keep the JS mirror in sync.** `src/terrain.js` duplicates the shader's
   `terrain()` so the player walks on what is drawn. Change both together.
   Same for `src/atmosphere.js` vs the shader's `atmosphere()`. Shared numbers
   live in `src/config.js`.
5. **Performance budget:** ~60 fps at the adaptive resolution on a mid-range
   laptop GPU. Adaptive scaling (`main.js`) drops resolution down to 30%; if a
   feature makes it sit at 30%, make the feature cheaper.

## Layout

| File | What |
|---|---|
| `index.html` | page, HUD, overlay |
| `src/main.js` | WebGL setup, player physics, camera, render loop, adaptive res, auto exposure |
| `src/shaders.js` | the whole renderer (one fragment shader) |
| `src/terrain.js` | JS copy of terrain height (walking/collision, spawn) |
| `src/atmosphere.js` | JS copy of the sky model (sun colour + ambient per frame) |
| `src/controls.js` | keyboard/mouse/touch |
| `src/config.js` | shared constants |
| `tools/serve.mjs` | zero-dependency static server |
| `tools/screenshot.mjs` | headless renders to `shots/` |

## Seeing your work (do this after every visual change)

```bash
npm install                       # once
npx playwright install chromium   # once (add --with-deps on a fresh Linux box)
npm run shot                      # renders presets -> shots/*.png
npm run shot -- "t=7&cam=120,2,-40,1.2,0.05" my_view   # a custom view
```

Then **open the PNGs and look at them** before saying a change works. The
script also prints shader compile errors with line numbers. It renders with
SwiftShader (CPU), so a frame can take ~10–60 s: that is normal.

URL params (also work in a real browser): `t` hour of day (6 sunrise, 12
noon, 18 sunset), `cam=x,heightAboveGround,z,yaw,pitch`, `exp` exposure
multiplier, `q` fixed resolution scale, `shot` deterministic still frame.

Run locally with `npm run dev` → http://localhost:8080.

## Shipping

- Pushing to `main` deploys to GitHub Pages automatically (Pages serves the
  repo root of `main` as static files; `.nojekyll` keeps it raw). The live URL
  is in README.md.
- Cloud sessions usually work on a branch: open a PR; it goes live once merged
  to `main`. If the owner says "ship it" / "make it live", merge to `main`.
- Commit `shots/` images only when they show a meaningful new look (keep the
  repo small); `.gitignore` ignores them by default.

## Owner preferences

- Final replies short: a few bullets on what changed + anything the owner
  must do, plus the screenshot(s) that prove it.
- Favour realism: physically plausible light, real-world scale (metres),
  natural colour values (albedo 0.04–0.9, linear space, tonemapped).
