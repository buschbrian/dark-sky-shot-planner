/**
 * Clock times are shown in the zone of the place being planned, not the
 * reader's: an Arizona spot read from Utah is an hour off all summer.
 */

import tzlookup from "@photostructure/tz-lookup";

const FALLBACK_ZONE = "America/Denver";

export function siteZone(latitude: number, longitude: number): string {
  try {
    return tzlookup(latitude, longitude);
  } catch {
    return FALLBACK_ZONE;
  }
}

/** Calendar date (YYYY-MM-DD) of an instant in `zone`. */
export function dateInZone(when: Date, zone: string): string {
  // en-CA writes ISO dates.
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(when);
}

/** The instant at `hour`:00 on `isoDate` by the clocks in `zone`. */
export function instantInZone(isoDate: string, hour: number, zone: string): Date {
  const wall = Date.parse(`${isoDate}T${String(hour).padStart(2, "0")}:00:00Z`);
  let guess = wall;
  // The second pass settles a guess that landed across a clock change.
  for (let i = 0; i < 2; i++) guess = wall - offsetMs(new Date(guess), zone);
  return new Date(guess);
}

function offsetMs(when: Date, zone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(when);
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
  const wall = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  return wall - Math.floor(when.getTime() / 1000) * 1000;
}

export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 0 = Sunday. */
export function weekday(isoDate: string): number {
  return new Date(`${isoDate}T12:00:00Z`).getUTCDay();
}

/** "Sat, Jan 2" */
export function dateLabel(isoDate: string): string {
  return new Intl.DateTimeFormat([], {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(new Date(`${isoDate}T12:00:00Z`));
}

export function clock(when: Date, zone: string): string {
  return new Intl.DateTimeFormat([], {
    timeZone: zone,
    hour: "numeric",
    minute: "2-digit",
  }).format(when);
}

/** "MST", for naming the zone the times are in. */
export function zoneAbbreviation(when: Date, zone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    timeZoneName: "short",
  }).formatToParts(when);
  return parts.find((p) => p.type === "timeZoneName")?.value ?? zone;
}
