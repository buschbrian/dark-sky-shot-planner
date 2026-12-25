/**
 * The calculated southern skyline for any spot, from AWS Terrain Tiles
 * (keyless; mostly USGS 3DEP here). About 1.6 MB, so callers ask only when the
 * Galactic Center is up for it to hide.
 */

import type { HorizonFn } from "../astronomy/horizon";
import { decodeTerrarium, type ElevationTile } from "./png";
import { skylineFn, traceSkyline, type TileId } from "./skyline";

const TILES = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium";
/** The Galactic Center stays inside these azimuths from anywhere north of 25°N. */
const FROM_AZIMUTH = 120;
const TO_AZIMUTH = 240;

const cache = new Map<string, Promise<HorizonFn>>();

export function spotSkyline(latitude: number, longitude: number): Promise<HorizonFn> {
  const key = `${latitude},${longitude}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const skyline = traceSkyline(latitude, longitude, FROM_AZIMUTH, TO_AZIMUTH, loadTile).then(
    (altitudes) => skylineFn(FROM_AZIMUTH, altitudes),
  );
  cache.set(key, skyline);
  skyline.catch(() => cache.delete(key));
  return skyline;
}

async function loadTile({ z, x, y }: TileId): Promise<ElevationTile> {
  const url = `${TILES}/${z}/${x}/${y}.png`;
  // One dropped connection out of twenty should not lose the skyline.
  const res = await get(url).catch(() => get(url));
  if (!res.ok) throw new Error(`terrain tile ${res.status}`);
  return decodeTerrarium(new Uint8Array(await res.arrayBuffer()));
}

const get = (url: string): Promise<Response> => fetch(url, { signal: AbortSignal.timeout(20_000) });
