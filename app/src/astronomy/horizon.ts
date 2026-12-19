/**
 * Measured terrain horizons (published by pipelines/horizons as
 * horizons/index.json). A site's profile applies only within its
 * match radius; everywhere else the astronomy keeps its flat horizon.
 */

export interface HorizonSite {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  match_radius_m: number;
  method: string;
  measured_on: string;
  measured_azimuths: number;
  /** Terrain altitude (deg) for azimuths 0..359; null where unmeasured. */
  altitudes_deg: (number | null)[];
}

export interface HorizonIndexJson {
  sites: HorizonSite[];
}

/** Terrain altitude toward `azimuthDeg` (0 = north, clockwise). */
export type HorizonFn = (azimuthDeg: number) => number;

const EARTH_RADIUS_M = 6_371_008.8;

export function distanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(a));
}

/** The nearest site whose match radius covers the point, or null. */
export function siteFor(
  index: HorizonIndexJson | null,
  latitude: number,
  longitude: number,
): HorizonSite | null {
  let best: { site: HorizonSite; d: number } | null = null;
  for (const site of index?.sites ?? []) {
    const d = distanceMeters(latitude, longitude, site.latitude, site.longitude);
    if (d <= site.match_radius_m && (!best || d < best.d)) best = { site, d };
  }
  return best?.site ?? null;
}

/**
 * Linear interpolation between whole-degree samples, wrapping 359 -> 0.
 * An unmeasured neighbour counts as a flat (0°) horizon.
 */
export function horizonFn(site: HorizonSite): HorizonFn {
  const alt = site.altitudes_deg;
  const at = (i: number): number => alt[((i % 360) + 360) % 360] ?? 0;
  return (azimuthDeg) => {
    const az = ((azimuthDeg % 360) + 360) % 360;
    const lo = Math.floor(az);
    const frac = az - lo;
    return at(lo) * (1 - frac) + at(lo + 1) * frac;
  };
}
