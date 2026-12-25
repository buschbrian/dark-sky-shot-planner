/**
 * The Answer. Text-first: every number carries its source and age, nothing
 * is presented as more authoritative than it is.
 */

import type { HorizonSite } from "../astronomy/horizon";
import type { NightReport, TerrainVisibility } from "../astronomy/planner";
import { clock, zoneAbbreviation } from "../time/zone";

export interface AnswerContext {
  report: NightReport;
  lat: number;
  lon: number;
  gcMinAltDeg: number;
  /** IANA zone of the spot; every clock time is shown in it. */
  zone: string;
  /** Modelled city glow; null outside the grid or when it is not published. */
  glow: { label: string; year: number } | null;
  /** The measured horizon the report was computed against, if one covers this spot. */
  horizonSite: HorizonSite | null;
  /** A calculated skyline is on its way; its row is filled in later. */
  awaitingSkyline: boolean;
}

export function fmtMinutes(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `${h} h ${m} min` : `${m} min`;
}

export function renderAnswer(el: HTMLElement, ctx: AnswerContext): void {
  el.replaceChildren();

  const { report, gcMinAltDeg } = ctx;
  const localTime = (d: Date): string => clock(d, ctx.zone);

  if (report.noAstronomicalDarkness || !report.darkness) {
    el.append(
      verdict(
        "No astronomical darkness on this date at this location.",
        "The sun never gets below −18° tonight (high latitude, summer). There is no window to plan around — pick a different date or a location farther south.",
      ),
    );
    return;
  }

  // Headline: moon-free astronomical darkness in minutes.
  const headline = document.createElement("p");
  headline.className = "headline";
  const strong = document.createElement("strong");
  strong.textContent = `${fmtMinutes(report.moonFreeMinutes)} of moon-free darkness`;
  headline.append(strong);
  el.append(headline);

  const span = (iv: { start: Date; end: Date }): string =>
    `${localTime(iv.start)} – ${localTime(iv.end)} (${fmtMinutes(
      Math.round((iv.end.getTime() - iv.start.getTime()) / 60000),
    )})`;
  const rows: [string, string, string?][] = [
    [
      "Astronomical dark",
      `${span(report.darkness)}, ${zoneAbbreviation(report.darkness.start, ctx.zone)}`,
    ],
    [
      "Dark with no moon",
      report.moonFreeWindows.map(span).join("; ") || "none: the moon is up through all of it",
    ],
    ["Cloud cover forecast", "Checking…", "clouds"],
    ["Land", "Checking…", "land"],
    ["Moon", `${Math.round(report.moonIllumFraction * 100)}% lit`],
    [
      "Moon events in dark",
      [
        report.moonset ? `moonset ${localTime(report.moonset)}` : null,
        report.moonrise ? `moonrise ${localTime(report.moonrise)}` : null,
      ]
        .filter(Boolean)
        .join(", ") || "none during darkness",
    ],
  ];

  if (!report.gc.risesDuringDarkness) {
    rows.push([
      "Galactic Center",
      `Not above the horizon during darkness tonight — it is out of season here. Try April through September.`,
    ]);
  } else {
    const usable =
      (report.gc.maxAltitudeDeg ?? -90) >= gcMinAltDeg
        ? `usable (threshold ${gcMinAltDeg}°)`
        : `below the ${gcMinAltDeg}° useful-photography threshold`;
    rows.push([
      "Galactic Center",
      `peaks ${report.gc.maxAltitudeDeg}° at ${localTime(report.gc.maxAltitudeAt!)} — ${usable}`,
    ]);
  }

  if (ctx.horizonSite && report.gc.risesDuringDarkness && report.gc.terrain) {
    rows.push([
      "Terrain horizon",
      terrainText(report.gc.terrain, measuredSource(ctx.horizonSite), ctx.zone),
    ]);
  } else if (ctx.awaitingSkyline) {
    rows.push(["Terrain horizon", "Checking…", "terrain"]);
  }

  if (ctx.glow) {
    rows.push([
      "City glow",
      `${ctx.glow.label}. Estimated from ${ctx.glow.year} satellite measurements of lights within 200 km; terrain and haze are not included.`,
    ]);
  }

  const dl = document.createElement("dl");
  dl.className = "answer-grid";
  for (const [dtText, ddText, key] of rows) {
    const dt = document.createElement("dt");
    dt.textContent = dtText;
    const dd = document.createElement("dd");
    dd.textContent = ddText;
    if (key) dd.dataset.row = key;
    dl.append(dt, dd);
  }
  el.append(dl);
}

/** Fill a row whose value arrives after the answer is on screen. */
export function setAnswerRow(el: HTMLElement, key: "clouds" | "land" | "terrain", text: string): void {
  const dd = el.querySelector<HTMLElement>(`[data-row="${key}"]`);
  if (dd) dd.textContent = text;
}

export const CALCULATED_SOURCE =
  "skyline calculated from USGS elevation data. Trees and buildings are not included, and walls close by can be off by a degree or two";

export function measuredSource(site: HorizonSite): string {
  return `measured skyline for ${site.name} (${site.method}, ${site.measured_on}${
    site.measured_azimuths < 360
      ? `; ${site.measured_azimuths}° of azimuth measured, the rest assumed flat`
      : ""
  })`;
}

export function terrainText(terrain: TerrainVisibility, source: string, zone: string): string {
  const localTime = (d: Date): string => clock(d, zone);
  if (!terrain.clearsAt) {
    return `Stays behind the terrain all through moon-free darkness — ${source}.`;
  }
  const clears = terrain.clearAtStart
    ? "Already above the terrain when moon-free darkness begins"
    : `Clears the terrain at ${localTime(terrain.clearsAt)}`;
  return `${clears}; at most ${terrain.maxClearanceDeg}° above it, at ${localTime(
    terrain.maxClearanceAt,
  )} — ${source}.`;
}

export function renderAnswerError(el: HTMLElement, message: string): void {
  el.replaceChildren(verdict(message));
}

function verdict(title: string, detail?: string): HTMLElement {
  const box = document.createElement("div");
  box.className = "verdict";
  const p = document.createElement("p");
  p.className = "headline";
  p.textContent = title;
  box.append(p);
  if (detail) {
    const d = document.createElement("p");
    d.textContent = detail;
    box.append(d);
  }
  return box;
}
