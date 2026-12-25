/** The verdict line and the night timeline under it. */

import { darknessWindow, moonUpIntervals, type Interval, type NightReport } from "../astronomy/planner";
import { cloudHours, intersect, type CloudHour } from "../night/hours";
import type { Verdict } from "../night/verdict";
import { addDays, clock, instantInZone } from "../time/zone";
import type { CloudForecast } from "../weather/openmeteo";

const LEVEL_TEXT: Record<Verdict["level"], string> = { go: "Go", maybe: "Maybe", no: "No" };
/** Sunrise and sunset: the sun's upper edge on a refracted horizon. */
const SUNSET_ALTITUDE_DEG = -0.833;

export function renderVerdict(
  el: HTMLElement,
  verdict: Verdict | null,
  core: readonly Interval[],
  zone: string,
): void {
  const title = document.createElement("p");
  title.className = "verdict-title";
  const detail = document.createElement("p");
  detail.className = "verdict-detail";
  if (!verdict) {
    el.dataset.level = "pending";
    title.textContent = "Checking clouds and land…";
    el.replaceChildren(title);
    return;
  }
  el.dataset.level = verdict.level;
  title.textContent = LEVEL_TEXT[verdict.level];
  detail.textContent = [...verdict.reasons, stretchText(verdict, core, zone)]
    .filter(Boolean)
    .join(" ");
  el.replaceChildren(title, detail);
}

function stretchText(verdict: Verdict, core: readonly Interval[], zone: string): string {
  const { stretch, level } = verdict;
  if (!stretch) return "";
  const range = (iv: Interval): string => `${clock(iv.start, zone)} – ${clock(iv.end, zone)}`;
  const lead = level === "go" ? "Clear, dark and moonless" : "Best stretch:";
  const [up] = intersect(core, [stretch]);
  const milkyWay = up
    ? `Milky Way core up ${range(up)}.`
    : "The Milky Way core is not in view then.";
  return `${lead} ${range(stretch)}. ${milkyWay}`;
}

export interface TimelineInput {
  report: NightReport;
  latitude: number;
  longitude: number;
  eveningUtc: Date;
  date: string;
  zone: string;
  core: readonly Interval[];
  /** undefined while it is on its way; null when there is none. */
  forecast?: CloudForecast | null | undefined;
  stretch?: Interval | null;
}

/** Sunset to sunrise, one labelled row per thing that matters. */
export function renderTimeline(el: HTMLElement, input: TimelineInput): void {
  const { report, latitude, longitude, zone, core, forecast } = input;
  const night = darknessWindow(latitude, longitude, input.eveningUtc, SUNSET_ALTITUDE_DEG).window;
  el.hidden = !night || !report.darkness;
  if (!night || !report.darkness) return;

  const moon = intersect(moonUpIntervals(latitude, longitude, night.start, night.end), [night]);
  const clouds = forecast ? cloudHours(forecast, night) : [];
  const range = (iv: Interval): string => `${clock(iv.start, zone)} to ${clock(iv.end, zone)}`;
  const list = (ivs: readonly Interval[], none: string): string =>
    ivs.map(range).join(", ") || none;

  const rows = [
    row("Dark", night, [report.darkness], range, range(report.darkness)),
    row("Moon up", night, moon, range, list(moon, "not up")),
    row("Core up", night, core, range, list(core, "not in view in the dark")),
    row("Clouds", night, clouds, (h) => `${range(h)}: ${h.cover}% cloud`, cloudSummary(clouds, zone, forecast)),
  ];
  if (input.stretch) {
    const best = row("Best", night, [input.stretch], range, range(input.stretch));
    best.classList.add("best");
    rows.push(best);
  }
  el.replaceChildren(axis(night, input.date, zone), ...rows);
}

function row<T extends Interval & Partial<CloudHour>>(
  name: string,
  night: Interval,
  segments: readonly T[],
  tip: (segment: T) => string,
  summary: string,
): HTMLElement {
  const li = document.createElement("li");
  const label = document.createElement("span");
  label.className = "tl-label";
  label.textContent = name;
  const text = document.createElement("span");
  text.className = "visually-hidden";
  text.textContent = `: ${summary}`;
  const track = document.createElement("span");
  track.className = "tl-track";
  track.setAttribute("aria-hidden", "true");
  if (!segments.length) {
    // An empty cloud row must not look like a clear sky.
    const note = document.createElement("em");
    note.textContent = summary;
    track.append(note);
  }
  for (const segment of segments) {
    const bar = document.createElement("span");
    const from = share(segment.start, night);
    bar.style.left = `${from}%`;
    bar.style.width = `${share(segment.end, night) - from}%`;
    if (segment.cover !== undefined) bar.style.opacity = String(segment.cover / 100);
    bar.title = tip(segment);
    track.append(bar);
  }
  li.append(label, text, track);
  return li;
}

function axis(night: Interval, date: string, zone: string): HTMLElement {
  const li = document.createElement("li");
  li.className = "tl-axis";
  li.setAttribute("aria-hidden", "true");
  const track = document.createElement("span");
  track.className = "tl-track";
  for (const hour of [18, 21, 24, 27, 30]) {
    const day = hour < 24 ? date : addDays(date, 1);
    const at = instantInZone(day, hour % 24, zone);
    const pos = share(at, night);
    if (pos < 0 || pos > 100) continue;
    const tick = document.createElement("span");
    tick.style.left = `${pos}%`;
    tick.textContent = `${((hour + 11) % 12) + 1} ${hour < 24 ? "PM" : "AM"}`;
    track.append(tick);
  }
  li.append(document.createElement("span"), track);
  return li;
}

function cloudSummary(
  hours: readonly CloudHour[],
  zone: string,
  forecast: CloudForecast | null | undefined,
): string {
  if (forecast === undefined) return "checking the forecast";
  if (!hours.length) return "no forecast for this night";
  return hours.map((h) => `${clock(h.start, zone)} ${h.cover}%`).join(", ");
}

function share(at: Date, night: Interval): number {
  const span = night.end.getTime() - night.start.getTime();
  return ((at.getTime() - night.start.getTime()) / span) * 100;
}
