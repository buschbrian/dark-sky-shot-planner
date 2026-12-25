import { describe, expect, it } from "vitest";

import { planNight } from "../src/astronomy/planner";
import type { LandRecord } from "../src/land/padus";
import { clearStretches, coreUp, intersect, minutesOf } from "../src/night/hours";
import { nightVerdict, type VerdictInput } from "../src/night/verdict";
import type { CloudForecast } from "../src/weather/openmeteo";

const SPOT = { latitude: 38.38, longitude: -109.88 };
/** New moon, June: dark 10:40 PM to 4 AM MDT, core up for most of it. */
const JUNE = planNight({ ...SPOT, eveningUtc: new Date("2027-06-05T03:00:00Z") });
const DAY_BEFORE = new Date("2027-06-04T12:00:00Z");

/** Hourly cover from a function of the UTC hour, June 4-6. */
const clouds = (cover: (h: number) => number | null): CloudForecast => ({
  fetchedAt: DAY_BEFORE,
  hourly: Array.from({ length: 72 }, (_, i) => {
    const at = new Date(Date.parse("2027-06-04T00:00:00Z") + i * 3_600_000);
    return { timeUtc: at.toISOString().slice(0, 16), cloudCover: cover(at.getUTCHours()) };
  }),
});
const land = (access: LandRecord["access"]): LandRecord[] => [
  { manager: "BLM", classKey: "federal_blm", unit: null, access, recordYear: 2022 },
];
const judge = (over: Partial<VerdictInput> = {}) =>
  nightVerdict({
    report: JUNE,
    now: DAY_BEFORE,
    forecast: clouds(() => 5),
    land: land("open"),
    glow: { index: 0.05, noticeable: 1, city: 40 },
    ...over,
  });

describe("nightVerdict", () => {
  it("says go only when every check passes", () => {
    const v = judge();
    expect(v).toMatchObject({ level: "go", reasons: [] });
    expect(minutesOf(v.stretch!)).toBe(JUNE.moonFreeMinutes);
  });

  it("never says go on something it does not know", () => {
    for (const unknown of [
      { forecast: null },
      { forecast: clouds((h) => (h === 7 ? null : 5)) },
      { land: null },
      { land: [] },
      { land: land("unknown") },
      { land: land("restricted") },
      { now: new Date("2027-05-28T12:00:00Z") },
      { glow: { index: 6, noticeable: 1, city: 40 } },
    ]) {
      const v = judge(unknown);
      expect(v.level).toBe("maybe");
      expect(v.reasons).toHaveLength(1);
    }
  });

  it("says no, and why, when one thing rules the night out", () => {
    expect(judge({ forecast: clouds(() => 95) }).reasons).toEqual([
      "Clouds are forecast over the dark hours.",
    ]);
    expect(judge({ land: land("closed") }).level).toBe("no");
    expect(judge({ glow: { index: 130, noticeable: 1, city: 40 } }).level).toBe("no");
    expect(judge({ now: new Date("2027-06-05T15:00:00Z") }).reasons).toEqual(["This night is over."]);
    const fullMoon = planNight({ ...SPOT, eveningUtc: new Date("2027-06-19T03:00:00Z") });
    expect(judge({ report: fullMoon, now: new Date("2027-06-18T12:00:00Z") }).level).toBe("no");
  });

  it("finds the clear part of a night that clouds over", () => {
    const v = judge({ forecast: clouds((h) => (h >= 8 && h < 14 ? 100 : 0)) });
    expect(v.level).toBe("go");
    expect(v.stretch!.start).toEqual(JUNE.darkness!.start);
    expect(v.stretch!.end.toISOString()).toBe("2027-06-05T07:30:00.000Z");
  });

  it("counts only what is left of a night in progress", () => {
    const v = judge({ now: new Date("2027-06-05T08:30:00Z") });
    expect(v.level).toBe("maybe");
    expect(v.stretch!.start.toISOString()).toBe("2027-06-05T08:30:00.000Z");
  });
});

describe("hours of the night", () => {
  it("does not join clear hours across a missing one", () => {
    const gap = clouds((h) => (h === 7 ? null : 0));
    expect(clearStretches(gap, JUNE.moonFreeWindows, 30)).toHaveLength(2);
  });

  it("holds the core back behind measured terrain", () => {
    const flat = coreUp(SPOT.latitude, SPOT.longitude, JUNE.darkness!, 12);
    const walled = coreUp(SPOT.latitude, SPOT.longitude, JUNE.darkness!, 12, () => 20);
    expect(flat).toHaveLength(1);
    expect(minutesOf(walled[0]!)).toBeLessThan(minutesOf(flat[0]!));
    expect(coreUp(SPOT.latitude, SPOT.longitude, JUNE.darkness!, 12, () => 60)).toEqual([]);
  });

  it("intersects only real overlaps", () => {
    const iv = (a: number, b: number) => ({ start: new Date(a), end: new Date(b) });
    expect(intersect([iv(0, 5)], [iv(5, 9), iv(3, 4)])).toEqual([iv(3, 4)]);
  });
});
