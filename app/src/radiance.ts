/**
 * Point lookup against the pipeline-emitted sky-glow grid: a modelled index
 * of the city light reaching a spot, not a sky-quality reading
 * (pipelines/light_pollution/skyglow.py).
 */

import type { AppConfigJson } from "./config";

export interface SkyGlowGrid {
  source_year: number;
  west: number;
  south: number;
  east: number;
  north: number;
  rows: number[][];
}

export function sampleGlow(grid: SkyGlowGrid, lat: number, lon: number): number | null {
  if (
    lat > grid.north ||
    lat < grid.south ||
    lon < grid.west ||
    lon > grid.east ||
    grid.rows.length === 0
  ) {
    return null;
  }
  const nRows = grid.rows.length;
  const nCols = grid.rows[0]!.length;
  const r = Math.round(((grid.north - lat) / (grid.north - grid.south)) * (nRows - 1));
  const c = Math.round(((lon - grid.west) / (grid.east - grid.west)) * (nCols - 1));
  return grid.rows[r]?.[c] ?? null;
}

export function glowLabel(index: number, config: Pick<AppConfigJson, "sky_glow">): string {
  let label = "";
  for (const bp of config.sky_glow.breakpoints) {
    if (index >= bp.index) label = bp.label;
  }
  return label;
}
