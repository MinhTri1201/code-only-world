// Everything the shader needs for one frame, as plain arrays. Used by the
// page (main.js) and by the headless renderer (tools/glshot.mjs), so a
// screenshot shows exactly what the game would draw.

import { MASTS, MAX_DRONES, MAX_BOLTS } from './config.js';
import { terrainHeight } from './world.js';

export const UNIFORM_TYPES = {
  uRes: '2f', uTime: '1f', uCamPos: '3f', uCamRot: 'm3', uTanHalfFov: '1f',
  uSunDir: '3f', uSunE: '3f', uSkyAmb: '3f', uExposure: '1f', uSunECloud: '3f',
  uMoonDir: '3f', uMoonE: '3f', uNight: '1f', uStarAngle: '1f',
  'uDrone[0]': '4fv', 'uDroneB[0]': '4fv', 'uBolt[0]': '4fv',
  uTracerA: '4f', uTracerB: '3f', uGun: '4f', uGunLight: '2f', uCore: '1f', 'uMast[0]': '4fv',
};

const MAST_U = MASTS.flatMap(([x, z]) => [x, terrainHeight(x, z) - 0.5, z, 34]);

// camera basis from yaw/pitch (yaw 0 looks toward -z = north)
export function cameraBasis(yaw, pitch) {
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const sy = Math.sin(yaw), cy = Math.cos(yaw);
  const fwd = [-sy * cp, sp, -cy * cp];
  const right = [cy, 0, -sy];
  const up = [
    right[1] * fwd[2] - right[2] * fwd[1],
    right[2] * fwd[0] - right[0] * fwd[2],
    right[0] * fwd[1] - right[1] * fwd[0],
  ];
  return { fwd, right, up };
}

export function frameUniforms({ w, h, time, cam, fovY, light, exposure, game, sunVis, indoor }) {
  const { fwd, right, up } = cameraBasis(cam.yaw, cam.pitch);
  const back = fwd.map((v) => -v);
  const drone = [], droneB = [];
  for (let k = 0; k < MAX_DRONES; k++) {
    const d = game.drones[k];
    if (!d) { drone.push(0, -1000, 0, 0); droneB.push(0, 0, 0, 0); continue; }
    drone.push(d.pos[0], d.pos[1], d.pos[2], d.alive ? 1 : 0);
    droneB.push(d.yaw, d.tilt, d.flash, d.explode);
  }
  const bolt = [];
  for (let k = 0; k < MAX_BOLTS; k++) {
    const b = game.bolts[k];
    if (b) bolt.push(b.pos[0], b.pos[1], b.pos[2], 1); else bolt.push(0, -1000, 0, 0);
  }
  const tr = game.tracer, g = game.gun;
  return {
    uRes: [w, h], uTime: time, uCamPos: [cam.x, cam.y, cam.z],
    uCamRot: [...right, ...up, ...back], uTanHalfFov: Math.tan(fovY / 2),
    uSunDir: light.sun, uSunE: light.sunE, uSkyAmb: light.amb, uSunECloud: light.sunECloud,
    uMoonDir: light.moon, uMoonE: light.moonE, uNight: light.night, uStarAngle: light.starAngle,
    uExposure: exposure,
    'uDrone[0]': drone, 'uDroneB[0]': droneB, 'uBolt[0]': bolt,
    uTracerA: [...tr.a, tr.fade], uTracerB: tr.b,
    uGun: [g.visible ? 1 : 0, g.recoil, g.flash, g.bob],
    uGunLight: [sunVis, indoor], uCore: game.coreOn ? 1 : 0,
    'uMast[0]': MAST_U,
  };
}
