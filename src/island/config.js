// Saltglass Key: shared numbers for the island level (shader + JS mirror).
// Coordinates in metres. North is -z: the beach is in the south (+z), the
// basalt cliffs and the Meridian Array station are in the north.

export const ISLAND = {
  water: 0.0,              // sea level
  radius: [380.0, 340.0],  // island ellipse (x, z) before the coastline noise
  padH: 26.0,              // flat concrete apron in front of the station = station floor
  hallZ: -186.0,           // centre of the round core hall
  maxH: 80.0,              // nothing on the terrain is higher (raymarch bound)
  eye: 1.7,
  cloudCoverage: 0.6,      // a storm is building
};

// Station bounding box (everything of the station lives inside it).
export const STATION = {
  min: [-16.0, ISLAND.padH - 1.0, -202.0],
  max: [16.0, ISLAND.padH + 14.0, -121.0],
  doorZ: -122.7,           // outer face of the door frame
};

export const MAX_DRONES = 6;
export const MAX_BOLTS = 8;
export const MASTS = [[-58, -176], [12, -192], [62, -168]]; // x, z on the cliff top
