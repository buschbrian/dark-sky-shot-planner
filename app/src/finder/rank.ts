/**
 * The trip finder's math: which places, on which nights, give the most
 * usable dark time. Pure functions; the caller supplies the forecasts.
 */

import * as Astronomy from "astronomy-engine";

import {
  GC_DEC_DEG,
  GC_RA_HOURS,
  darknessWindow,
  moonFreeWindows,
  moonUpIntervals,
  type MoonFreeWindow,
} from "../astronomy/planner";
import { eveningOf } from "../state/tonight";
import { addDays, siteZone, weekday } from "../time/zone";
import { averageCloudCover, type CloudForecast } from "../weather/openmeteo";

export interface Place {
  name: string;
  latitude: number;
  longitude: number;
  saved: boolean;
  /** Modelled city-glow index; null outside the grid. */
  glow: number | null;
}

/** What the sky does at one place on one night, before weather. */
export interface SkyNight {
  date: string;
  windows: MoonFreeWindow[];
  /** Moon-free astronomical darkness. */
  darkMinutes: number;
  /** The part of it with the Galactic Center usefully high. */
  coreMinutes: number;
}

export interface RankedNight extends SkyNight {
  cloudPct: number | null;
  /** Minutes that count: core or dark time, less its cloudy share when known. */
  value: number;
}

export interface RankedPlace {
  place: Place;
  nights: RankedNight[];
  best: RankedNight | null;
  /** City glow is obvious here, so it is listed after the darker places. */
  bright: boolean;
}

export interface Ranking {
  /** "core" when the Galactic Center is up on any night compared, else "dark". */
  target: "core" | "dark";
  /** False when the forecast does not cover every place and night. */
  usesClouds: boolean;
  places: RankedPlace[];
}

const CORE_SAMPLE_MINUTES = 10;
/** Below this the core is a formality, not a reason to choose a night. */
const CORE_SEASON_MINUTES = 30;
/** Differences smaller than this do not outrank a darker sky. */
const TIE_MINUTES = 30;

/** Evenings to compare; weekends are Friday and Saturday nights. */
export function nightsFrom(start: string, count: number, weekendsOnly: boolean): string[] {
  const nights = Array.from({ length: count }, (_, i) => addDays(start, i));
  return weekendsOnly ? nights.filter((d) => weekday(d) >= 5) : nights;
}

export function skyNight(
  latitude: number,
  longitude: number,
  date: string,
  coreMinAltitudeDeg: number,
): SkyNight {
  const { window } = darknessWindow(
    latitude,
    longitude,
    eveningOf(date, siteZone(latitude, longitude)),
  );
  const windows = window
    ? moonFreeWindows(window, moonUpIntervals(latitude, longitude, window.start, window.end))
    : [];
  return {
    date,
    windows,
    darkMinutes: windows.reduce((sum, w) => sum + w.minutes, 0),
    coreMinutes: coreMinutes(latitude, longitude, windows, coreMinAltitudeDeg),
  };
}

function coreMinutes(
  latitude: number,
  longitude: number,
  windows: readonly MoonFreeWindow[],
  minAltitudeDeg: number,
): number {
  const observer = new Astronomy.Observer(latitude, longitude, 0);
  let total = 0;
  for (const w of windows) {
    const steps = Math.max(1, Math.round(w.minutes / CORE_SAMPLE_MINUTES));
    const stepMs = (w.end.getTime() - w.start.getTime()) / steps;
    for (let i = 0; i < steps; i++) {
      const when = new Date(w.start.getTime() + (i + 0.5) * stepMs);
      const { altitude } = Astronomy.Horizon(when, observer, GC_RA_HOURS, GC_DEC_DEG);
      if (altitude >= minAltitudeDeg) total += stepMs / 60_000;
    }
  }
  return Math.round(total);
}

export function rankPlaces(
  entries: readonly { place: Place; nights: SkyNight[]; forecast: CloudForecast | null }[],
  noticeableGlow: number,
): Ranking {
  const target = entries.some((e) => e.nights.some((n) => n.coreMinutes >= CORE_SEASON_MINUTES))
    ? "core"
    : "dark";
  const withClouds = entries.map((e) => ({
    ...e,
    nights: e.nights.map((n) => ({
      ...n,
      cloudPct: e.forecast ? averageCloudCover(e.forecast, n.windows) : null,
    })),
  }));
  // Comparing a forecast night with an unforecast one would be a guess, so
  // clouds count for every night or for none.
  const darkNights = withClouds.flatMap((e) => e.nights.filter((n) => n.windows.length > 0));
  const usesClouds = darkNights.length > 0 && darkNights.every((n) => n.cloudPct !== null);

  const places = withClouds.map(({ place, nights }): RankedPlace => {
    const ranked = nights.map((n): RankedNight => {
      const minutes = target === "core" ? n.coreMinutes : n.darkMinutes;
      const clear = usesClouds && n.cloudPct !== null ? 1 - n.cloudPct / 100 : 1;
      return { ...n, value: Math.round(minutes * clear) };
    });
    const best = ranked.reduce<RankedNight | null>(
      (top, n) => (n.value > (top?.value ?? 0) ? n : top),
      null,
    );
    return { place, nights: ranked, best, bright: (place.glow ?? 0) >= noticeableGlow };
  });

  const step = (p: RankedPlace): number => Math.round((p.best?.value ?? 0) / TIE_MINUTES);
  places.sort(
    (a, b) =>
      Number(a.bright) - Number(b.bright) ||
      step(b) - step(a) ||
      (a.place.glow ?? Infinity) - (b.place.glow ?? Infinity) ||
      a.place.name.localeCompare(b.place.name),
  );
  return { target, usesClouds, places };
}
