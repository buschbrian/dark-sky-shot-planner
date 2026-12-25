import { darknessWindow } from "../astronomy/planner";
import { addDays, dateInZone, instantInZone } from "../time/zone";

/** The evening instant whose night a date names: 21:00 by the site's clocks. */
export function eveningOf(isoDate: string, zone: string): Date {
  return instantInZone(isoDate, 21, zone);
}

/**
 * The date that names "tonight" at a site: the night in progress until its
 * astronomical dawn, then the one that starts this evening. Where it never
 * gets astronomically dark, civil dawn ends the night.
 */
export function tonightIso(
  now: Date,
  site: { latitude: number; longitude: number; zone: string },
): string {
  const today = dateInZone(now, site.zone);
  const yesterday = addDays(today, -1);
  const evening = eveningOf(yesterday, site.zone);
  for (const altitude of [-18, -6]) {
    const { window } = darknessWindow(site.latitude, site.longitude, evening, altitude);
    if (window) return now >= window.start && now < window.end ? yesterday : today;
  }
  return today;
}
