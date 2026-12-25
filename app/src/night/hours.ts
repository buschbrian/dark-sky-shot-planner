/** Stretches of one night: when the core is up, when the sky is clear. */

import * as Astronomy from "astronomy-engine";

import type { HorizonFn } from "../astronomy/horizon";
import { GC_DEC_DEG, GC_RA_HOURS, type Interval } from "../astronomy/planner";
import type { CloudForecast } from "../weather/openmeteo";

const SAMPLE_MS = 5 * 60_000;
const HALF_HOUR_MS = 30 * 60_000;

export function minutesOf(iv: Interval): number {
  return Math.round((iv.end.getTime() - iv.start.getTime()) / 60_000);
}

export function intersect(a: readonly Interval[], b: readonly Interval[]): Interval[] {
  return a.flatMap((x) =>
    b.flatMap((y) => {
      const start = new Date(Math.max(x.start.getTime(), y.start.getTime()));
      const end = new Date(Math.min(x.end.getTime(), y.end.getTime()));
      return start < end ? [{ start, end }] : [];
    }),
  );
}

export function longest(intervals: readonly Interval[]): Interval | null {
  return intervals.reduce<Interval | null>(
    (top, iv) => (!top || minutesOf(iv) > minutesOf(top) ? iv : top),
    null,
  );
}

/** When the Galactic Center is usefully high, and above the terrain where that is measured. */
export function coreUp(
  latitude: number,
  longitude: number,
  within: Interval,
  minAltitudeDeg: number,
  horizon?: HorizonFn,
): Interval[] {
  const observer = new Astronomy.Observer(latitude, longitude, 0);
  const cells: Interval[] = [];
  for (let t = within.start.getTime(); t < within.end.getTime(); t += SAMPLE_MS) {
    const end = Math.min(t + SAMPLE_MS, within.end.getTime());
    // Sampled at the start of each step, as the planner's terrain times are.
    const start = new Date(t);
    const { altitude, azimuth } = Astronomy.Horizon(start, observer, GC_RA_HOURS, GC_DEC_DEG);
    if (altitude >= minAltitudeDeg && altitude > (horizon?.(azimuth) ?? 0)) {
      cells.push({ start, end: new Date(end) });
    }
  }
  return join(cells);
}

export interface CloudHour extends Interval {
  /** Percent of the sky covered. */
  cover: number;
}

/** Forecast hours over a night; each value stands for the half hour either side of it. */
export function cloudHours(forecast: CloudForecast, within: Interval): CloudHour[] {
  return forecast.hourly.flatMap((h) => {
    if (h.cloudCover === null) return [];
    const at = Date.parse(`${h.timeUtc}Z`);
    const cell = { start: new Date(at - HALF_HOUR_MS), end: new Date(at + HALF_HOUR_MS) };
    return intersect([cell], [within]).map((iv) => ({ ...iv, cover: h.cloudCover! }));
  });
}

/** Unbroken stretches of the windows with cloud at or below `maxCover`. */
export function clearStretches(
  forecast: CloudForecast,
  windows: readonly Interval[],
  maxCover: number,
): Interval[] {
  return windows.flatMap((w) => join(cloudHours(forecast, w).filter((h) => h.cover <= maxCover)));
}

function join(cells: readonly Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const { start, end } of cells) {
    const last = out[out.length - 1];
    if (last && last.end.getTime() === start.getTime()) last.end = end;
    else out.push({ start, end });
  }
  return out;
}
