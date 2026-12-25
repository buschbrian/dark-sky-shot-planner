/**
 * The skyline a spot sees, worked out from elevation tiles: along each
 * azimuth, the largest elevation angle to any ground out to 80 km, with earth
 * curvature and standard refraction. Ported from the iOS app's ray march
 * (ADR-0016).
 */

import type { HorizonFn } from "../astronomy/horizon";
import type { ElevationTile } from "./png";

const EARTH_RADIUS_M = 6_371_008.8;
/** Gauss's refraction coefficient, also the ArcGIS Skyline default. */
const REFRACTION = 0.13;
const EFFECTIVE_RADIUS_M = EARTH_RADIUS_M / (1 - REFRACTION);
const EYE_HEIGHT_M = 1.7;
const RAD = Math.PI / 180;
const TILE_SIZE = 256;

/** Finer tiles near the spot, where a ledge matters; coarser ones far out. */
export interface Ring {
  zoom: number;
  toMeters: number;
}
export const RINGS: readonly Ring[] = [
  { zoom: 14, toMeters: 1_000 },
  { zoom: 12, toMeters: 6_000 },
  { zoom: 10, toMeters: 80_000 },
];
const FIRST_SAMPLE_M = 20;
const STEP_GROWTH = 0.01;

export interface TileId {
  z: number;
  x: number;
  y: number;
}
export type TileLoader = (id: TileId) => Promise<ElevationTile>;

interface GridPoint {
  zoom: number;
  /** Pixel position in the zoom level's whole-world grid. */
  px: number;
  py: number;
}

/**
 * Skyline altitude (deg) for whole-degree azimuths `from` to `to`, clockwise.
 * Fails if any tile is missing: a partial skyline would read lower, and so
 * better, than the real one.
 */
export async function traceSkyline(
  latitude: number,
  longitude: number,
  from: number,
  to: number,
  load: TileLoader,
  rings: readonly Ring[] = RINGS,
): Promise<number[]> {
  const spot = gridPoint(latitude, longitude, rings[0]!.zoom);
  const distances = sampleDistances(rings);
  const rays = Array.from({ length: to - from + 1 }, (_, i) =>
    distances.map(({ meters, zoom }) => {
      const at = destination(latitude, longitude, from + i, meters);
      return gridPoint(at.latitude, at.longitude, zoom);
    }),
  );

  const needed = new Map<string, TileId>();
  for (const point of [spot, ...rays.flat()]) {
    for (const [x, y] of corners(point)) {
      const id = tileOf(point.zoom, x, y);
      needed.set(key(id), id);
    }
  }
  const tiles = new Map<string, ElevationTile>();
  await Promise.all([...needed].map(async ([k, id]) => tiles.set(k, await load(id))));

  const eye = elevation(spot, tiles) + EYE_HEIGHT_M;
  return rays.map((ray) =>
    ray.reduce(
      (top, point, i) => Math.max(top, angleDeg(eye, elevation(point, tiles), distances[i]!.meters)),
      -90,
    ),
  );
}

/** A skyline covering `from` onward as a horizon; flat outside it. */
export function skylineFn(from: number, altitudes: readonly number[]): HorizonFn {
  return (azimuthDeg) => {
    const i = azimuthDeg - from;
    const lo = Math.floor(i);
    if (lo < 0 || lo >= altitudes.length - 1) return 0;
    return altitudes[lo]! * (1 - (i - lo)) + altitudes[lo + 1]! * (i - lo);
  };
}

function sampleDistances(rings: readonly Ring[]): { meters: number; zoom: number }[] {
  const out: { meters: number; zoom: number }[] = [];
  let meters = FIRST_SAMPLE_M;
  for (const ring of rings) {
    for (; meters <= ring.toMeters; meters += Math.max(10, meters * STEP_GROWTH)) {
      out.push({ meters, zoom: ring.zoom });
    }
  }
  return out;
}

/** Apparent angle to ground `meters` away along the surface. */
export function angleDeg(eye: number, target: number, meters: number): number {
  const phi = meters / EFFECTIVE_RADIUS_M;
  const up = (EFFECTIVE_RADIUS_M + target) * Math.cos(phi) - (EFFECTIVE_RADIUS_M + eye);
  const across = (EFFECTIVE_RADIUS_M + target) * Math.sin(phi);
  return Math.atan2(up, across) / RAD;
}

function destination(
  latitude: number,
  longitude: number,
  azimuthDeg: number,
  meters: number,
): { latitude: number; longitude: number } {
  const delta = meters / EARTH_RADIUS_M;
  const theta = azimuthDeg * RAD;
  const phi = latitude * RAD;
  const sinPhi2 =
    Math.sin(phi) * Math.cos(delta) + Math.cos(phi) * Math.sin(delta) * Math.cos(theta);
  const dLambda = Math.atan2(
    Math.sin(theta) * Math.sin(delta) * Math.cos(phi),
    Math.cos(delta) - Math.sin(phi) * sinPhi2,
  );
  return { latitude: Math.asin(sinPhi2) / RAD, longitude: longitude + dLambda / RAD };
}

function gridPoint(latitude: number, longitude: number, zoom: number): GridPoint {
  const world = TILE_SIZE * 2 ** zoom;
  const mercator = Math.asinh(Math.tan(latitude * RAD));
  return {
    zoom,
    // Pixel values sit at pixel centers.
    px: ((longitude + 180) / 360) * world - 0.5,
    py: ((1 - mercator / Math.PI) / 2) * world - 0.5,
  };
}

function corners({ px, py }: GridPoint): [number, number][] {
  const x = Math.floor(px);
  const y = Math.floor(py);
  return [
    [x, y],
    [x + 1, y],
    [x, y + 1],
    [x + 1, y + 1],
  ];
}

const tileOf = (z: number, x: number, y: number): TileId => ({
  z,
  x: Math.floor(x / TILE_SIZE),
  y: Math.floor(y / TILE_SIZE),
});
const key = ({ z, x, y }: TileId): string => `${z}/${x}/${y}`;

/** Bilinear between the four nearest pixels, across tile edges. */
function elevation(point: GridPoint, tiles: ReadonlyMap<string, ElevationTile>): number {
  const [nw, ne, sw, se] = corners(point).map(([x, y]) => {
    const tile = tiles.get(key(tileOf(point.zoom, x, y)))!;
    return tile.meters[(y % TILE_SIZE) * TILE_SIZE + (x % TILE_SIZE)]!;
  });
  const fx = point.px - Math.floor(point.px);
  const fy = point.py - Math.floor(point.py);
  return (nw! * (1 - fx) + ne! * fx) * (1 - fy) + (sw! * (1 - fx) + se! * fx) * fy;
}
