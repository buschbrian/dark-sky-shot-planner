/**
 * Go, maybe or no for one spot on one night (ADR-0015). "Go" needs every
 * check to pass; anything unknown or marginal is a "maybe" that says why.
 */

import type { Interval, NightReport } from "../astronomy/planner";
import type { LandRecord } from "../land/padus";
import { averageCloudCover, type CloudForecast } from "../weather/openmeteo";
import { clearStretches, intersect, longest, minutesOf } from "./hours";

/** An unbroken clear, dark, moonless stretch this long is worth the drive. */
const GOOD_MINUTES = 120;
/** Less than this is not. */
const MIN_MINUTES = 60;
/** Hourly cloud cover, percent: clear enough to shoot, and too much to hope for a gap. */
const CLEAR_COVER = 30;
const OVERCAST_COVER = 70;
/** Cloud forecasts further ahead than this change too much to say "go". */
const TRUSTED_FORECAST_DAYS = 5;
const DAY_MS = 86_400_000;

export interface VerdictInput {
  report: NightReport;
  now: Date;
  /** null when there is none for this night, or it could not be fetched. */
  forecast: CloudForecast | null;
  /** null when the land lookup failed; empty when PAD-US has no record here. */
  land: readonly LandRecord[] | null;
  /** Modelled city glow; null when it is not known. */
  glow: { index: number; noticeable: number; city: number } | null;
}

export interface Verdict {
  level: "go" | "maybe" | "no";
  /** What limits the night, most important first; empty for a go. */
  reasons: string[];
  /** The longest usable stretch left; null when there is none. */
  stretch: Interval | null;
}

/** What the sky alone rules out, before clouds or land are known. */
export function skyBlocker(report: NightReport, now: Date): string | null {
  if (!report.darkness) return "It never gets fully dark on this date.";
  if (report.darkness.end <= now) return "This night is over.";
  const left = remaining(report, now);
  const total = left.reduce((sum, w) => sum + minutesOf(w), 0);
  if (total >= MIN_MINUTES) return null;
  if (report.moonFreeMinutes >= MIN_MINUTES) return "Under an hour of moonless dark is left.";
  return total === 0
    ? "The moon is up through all of the dark hours."
    : "Under an hour is both dark and moonless.";
}

export function nightVerdict({ report, now, forecast, land, glow }: VerdictInput): Verdict {
  const blocker = skyBlocker(report, now);
  if (blocker) return { level: "no", reasons: [blocker], stretch: null };

  const blockers: string[] = [];
  const cautions: string[] = [];
  const windows = remaining(report, now);
  let stretch = longest(windows);

  if (forecast === null || averageCloudCover(forecast, windows) === null) {
    cautions.push("There is no cloud forecast for this night.");
    if (stretch && minutesOf(stretch) < GOOD_MINUTES) {
      cautions.push("Under two moonless dark hours in a row.");
    }
  } else {
    const clear = longest(clearStretches(forecast, windows, CLEAR_COVER));
    const possible = longest(clearStretches(forecast, windows, OVERCAST_COVER));
    if (!possible || minutesOf(possible) < MIN_MINUTES) {
      blockers.push("Clouds are forecast over the dark hours.");
      stretch = null;
    } else if (!clear || minutesOf(clear) < MIN_MINUTES) {
      cautions.push("Partly cloudy through the dark hours.");
      stretch = possible;
    } else {
      stretch = clear;
      if (minutesOf(clear) < GOOD_MINUTES) {
        cautions.push("Under two clear, dark hours in a row.");
      }
    }
    if (report.darkness!.start.getTime() - now.getTime() > TRUSTED_FORECAST_DAYS * DAY_MS) {
      cautions.push("The cloud forecast is more than 5 days out, so check again closer to the night.");
    }
  }

  if (glow && glow.index >= glow.city) blockers.push("This is under a city sky.");
  else if (glow && glow.index >= glow.noticeable) cautions.push("City glow is obvious here.");

  const access = land?.[0]?.access;
  if (land === null) cautions.push("The land record could not be checked.");
  else if (access === undefined) {
    cautions.push("No public land is recorded here, so confirm you can be there.");
  } else if (access === "closed") blockers.push("The land is listed as closed to the public.");
  else if (access === "restricted") {
    cautions.push("Public access is listed as restricted, so check the rules first.");
  } else if (access === "unknown") cautions.push("Public access is not recorded, so confirm it first.");

  if (blockers.length) return { level: "no", reasons: blockers, stretch: null };
  return { level: cautions.length ? "maybe" : "go", reasons: cautions, stretch };
}

/** The moonless dark windows still to come. */
function remaining(report: NightReport, now: Date): Interval[] {
  return intersect(report.moonFreeWindows, [{ start: now, end: new Date(8.64e15) }]);
}
