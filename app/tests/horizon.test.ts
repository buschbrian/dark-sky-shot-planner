import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { distanceMeters, horizonFn, siteFor, type HorizonSite } from "../src/astronomy/horizon";
import { gcAltitude, planNight } from "../src/astronomy/planner";
import { measuredSource, terrainText } from "../src/ui/answer";

function site(altitudes: (number | null)[], over: Partial<HorizonSite> = {}): HorizonSite {
  return {
    id: "test",
    name: "Test Site",
    latitude: 38.374031,
    longitude: -109.965416,
    match_radius_m: 250,
    method: "test",
    measured_on: "2026-09-04",
    measured_azimuths: altitudes.filter((a) => a !== null).length,
    altitudes_deg: altitudes,
    ...over,
  };
}

const flat = (alt: number): number[] => Array.from({ length: 360 }, () => alt);

function candlestick(): HorizonSite {
  const csv = readFileSync(resolve(__dirname, "../../config/horizon-profiles/candlestick-camp.csv"), "utf8");
  const altitudes = csv
    .trim()
    .split("\n")
    .slice(1)
    .map((line) => Number(line.split(",")[1]));
  return site(altitudes, { id: "candlestick-camp", name: "Candlestick Camp" });
}

// A June night at Candlestick Camp: the GC is well up during moon-free darkness.
const JUNE = { latitude: 38.374031, longitude: -109.965416, eveningUtc: new Date("2026-06-16T03:00:00Z") };

describe("horizon profile lookup", () => {
  it("interpolates between whole degrees and wraps 359 -> 0", () => {
    const alts: (number | null)[] = flat(0);
    alts[10] = 2;
    alts[11] = 4;
    alts[359] = 6;
    alts[0] = 8;
    const h = horizonFn(site(alts));
    expect(h(10.5)).toBeCloseTo(3);
    expect(h(359.5)).toBeCloseTo(7);
    expect(h(-0.5)).toBeCloseTo(7);
    expect(h(370)).toBeCloseTo(2);
  });

  it("treats unmeasured azimuths as flat", () => {
    const alts: (number | null)[] = Array.from({ length: 360 }, () => null);
    alts[90] = 5;
    const h = horizonFn(site(alts));
    expect(h(90)).toBe(5);
    expect(h(200)).toBe(0);
  });

  it("matches a site only inside its radius, preferring the nearest", () => {
    const near = site(flat(1), { id: "near", latitude: 38.0, longitude: -110.0, match_radius_m: 500 });
    const far = site(flat(2), { id: "far", latitude: 38.003, longitude: -110.0, match_radius_m: 1000 });
    const index = { sites: [far, near] };
    expect(siteFor(index, 38.001, -110.0)?.id).toBe("near"); // ~111 m vs ~222 m
    expect(siteFor(index, 38.0055, -110.0)?.id).toBe("far"); // outside near's 500 m
    expect(siteFor(index, 38.05, -110.0)).toBeNull();
    expect(siteFor(null, 38.0, -110.0)).toBeNull();
  });

  it("measures distance on the sphere", () => {
    expect(distanceMeters(38, -110, 39, -110)).toBeCloseTo(111_195, -2);
  });
});

describe("Galactic Center against a measured horizon", () => {
  it("leaves the flat-horizon report untouched when no horizon is given", () => {
    expect(planNight(JUNE).gc.terrain).toBeNull();
  });

  it("a flat 0° profile clears exactly when the GC is above the horizon", () => {
    const { gc } = planNight({ ...JUNE, horizon: horizonFn(site(flat(0))) });
    expect(gc.terrain).not.toBeNull();
    expect(gc.terrain!.maxClearanceDeg).toBe(gc.maxAltitudeDeg);
    const at = gc.terrain!.clearsAt!;
    expect(gcAltitude(JUNE.latitude, JUNE.longitude, at)).toBeGreaterThan(0);
  });

  it("a higher wall delays the moment the GC clears it and lowers the clearance", () => {
    const low = planNight({ ...JUNE, horizon: horizonFn(site(flat(2))) }).gc.terrain!;
    const high = planNight({ ...JUNE, horizon: horizonFn(site(flat(15))) }).gc.terrain!;
    expect(high.clearsAt!.getTime()).toBeGreaterThan(low.clearsAt!.getTime());
    expect(high.maxClearanceDeg).toBeCloseTo(low.maxClearanceDeg - 13, 1);
  });

  it("a wall taller than the GC ever climbs means it never clears", () => {
    const { gc } = planNight({ ...JUNE, horizon: horizonFn(site(flat(59))) });
    expect(gc.terrain!.clearsAt).toBeNull();
    expect(gc.terrain!.maxClearanceDeg).toBeLessThan(0);
    expect(terrainText(gc.terrain!, measuredSource(site(flat(59))), "America/Denver")).toMatch(/^Stays behind the terrain/);
  });

  it("uses the real Candlestick Camp skyline (1–8.7° rim)", () => {
    const real = candlestick();
    const flatReport = planNight(JUNE).gc;
    const terrain = planNight({ ...JUNE, horizon: horizonFn(real) }).gc.terrain!;
    expect(terrain.clearsAt).not.toBeNull();
    // Clearance is the flat-horizon altitude minus a rim between 1.0° and 8.7°.
    expect(terrain.maxClearanceDeg).toBeLessThan(flatReport.maxAltitudeDeg! - 1);
    expect(terrain.maxClearanceDeg).toBeGreaterThan(flatReport.maxAltitudeDeg! - 8.8);
    expect(terrainText(terrain, measuredSource(real), "America/Denver")).toContain("measured skyline for Candlestick Camp");
  });

  it("says how much of a partial (photo-measured) profile is real", () => {
    const alts: (number | null)[] = Array.from({ length: 360 }, () => null);
    for (let az = 100; az < 220; az++) alts[az] = 3;
    const partial = site(alts);
    const terrain = planNight({ ...JUNE, horizon: horizonFn(partial) }).gc.terrain!;
    expect(terrainText(terrain, measuredSource(partial), "America/Denver")).toContain("120° of azimuth measured, the rest assumed flat");
  });
});
