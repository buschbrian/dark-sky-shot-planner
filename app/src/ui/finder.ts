/**
 * The trip finder list. One link per place, best first. The night bars repeat
 * what the text says, so they are hidden from screen readers.
 */

import type { RankedNight, RankedPlace, Ranking } from "../finder/rank";
import { dateLabel, weekday } from "../time/zone";
import { fmtMinutes } from "./answer";

const FIRST_SHOWN = 8;
const DAY_LETTERS = ["S", "M", "T", "W", "T", "F", "S"];

export interface FinderView {
  ranking: Ranking;
  /** Link to a place's answer on a night. */
  href: (place: RankedPlace["place"], date: string) => string;
  glowLabel: (glow: number) => string;
  forecastNote: string;
}

export function renderFinder(el: HTMLElement, view: FinderView): void {
  const { ranking } = view;
  const intro = document.createElement("p");
  intro.className = "hint";
  intro.textContent = `${introText(ranking)} ${view.forecastNote}`;

  const peak = Math.max(1, ...ranking.places.flatMap((p) => p.nights.map((n) => minutesOf(n, ranking))));
  const list = document.createElement("ol");
  list.className = "spot-list";
  ranking.places.forEach((p, i) => {
    const li = spotRow(p, view, peak);
    li.hidden = i >= FIRST_SHOWN;
    list.append(li);
  });
  const key = document.createElement("p");
  key.className = "hint";
  key.textContent = keyText(ranking);
  el.replaceChildren(intro, list);

  if (ranking.places.length > FIRST_SHOWN) {
    const more = document.createElement("button");
    more.type = "button";
    more.className = "secondary";
    more.textContent = `Show all ${ranking.places.length} places`;
    more.addEventListener("click", () => {
      const rows = [...list.children] as HTMLElement[];
      for (const row of rows) row.hidden = false;
      more.remove();
      rows[FIRST_SHOWN]?.querySelector("a")?.focus();
    });
    el.append(more);
  }
  el.append(key);
}

function introText({ target, usesClouds }: Ranking): string {
  const by = usesClouds ? " and cloud cover" : "";
  return target === "core"
    ? `Ranked by hours with the Milky Way core up in a dark, moonless sky${by}.`
    : `Ranked by dark, moonless hours${by}. The Milky Way core is not up at night on these dates.`;
}

function keyText({ target, usesClouds }: Ranking): string {
  const bars = target === "core" ? "core hours" : "dark hours";
  return (
    `Taller bars mean more ${bars}${usesClouds ? "; the lit part is the share forecast clear" : ""}. ` +
    "Near ties go to the darker sky, and places with obvious city glow come last."
  );
}

function minutesOf(n: RankedNight, { target }: Ranking): number {
  return target === "core" ? n.coreMinutes : n.darkMinutes;
}

function spotRow(p: RankedPlace, view: FinderView, peak: number): HTMLLIElement {
  const { ranking } = view;
  const li = document.createElement("li");
  const body = document.createElement("div");
  const link = document.createElement("a");
  link.className = "spot-name";
  link.textContent = p.place.name;
  link.href = view.href(p.place, p.best?.date ?? p.nights[0]!.date);
  body.append(link);
  if (p.place.saved) {
    const tag = document.createElement("span");
    tag.className = "event-kind";
    tag.textContent = "Saved";
    body.append(" ", tag);
  }

  const best = document.createElement("p");
  best.className = "spot-best";
  best.textContent = p.best
    ? `${dateLabel(p.best.date)}: ${bestText(p.best, ranking)}`
    : ranking.usesClouds && p.nights.some((n) => minutesOf(n, ranking) > 0)
      ? "Clouded out on every night compared"
      : "No usable dark time on these nights";
  body.append(best);

  if (p.place.glow !== null) {
    const sky = document.createElement("p");
    sky.className = "hint spot-sky";
    sky.textContent = view.glowLabel(p.place.glow);
    body.append(sky);
  }
  li.append(body, nightBars(p, ranking, peak));
  return li;
}

function bestText(n: RankedNight, ranking: Ranking): string {
  const parts =
    ranking.target === "core"
      ? [`core up ${fmtMinutes(n.coreMinutes)}`, `${fmtMinutes(n.darkMinutes)} dark`]
      : [`${fmtMinutes(n.darkMinutes)} dark`];
  if (ranking.usesClouds && n.cloudPct !== null) parts.push(`${n.cloudPct}% cloud`);
  return parts.join(", ");
}

/** Bar height is usable time; the filled part is the share forecast clear. */
function nightBars(p: RankedPlace, ranking: Ranking, peak: number): HTMLElement {
  const strip = document.createElement("div");
  strip.className = "nights";
  strip.setAttribute("aria-hidden", "true");
  for (const n of p.nights) {
    const minutes = minutesOf(n, ranking);
    const night = document.createElement("div");
    night.className = n === p.best ? "night best" : "night";
    night.title = `${dateLabel(n.date)}: ${bestText(n, ranking)}`;
    const track = document.createElement("div");
    track.className = "night-track";
    const bar = document.createElement("div");
    bar.className = "night-bar";
    bar.style.height = `${(minutes / peak) * 100}%`;
    const clear = document.createElement("div");
    clear.className = "night-clear";
    clear.style.height = `${minutes ? (n.value / minutes) * 100 : 0}%`;
    bar.append(clear);
    track.append(bar);
    night.append(track);
    if (p.nights.length <= 10) {
      const day = document.createElement("span");
      day.textContent = DAY_LETTERS[weekday(n.date)]!;
      night.append(day);
    }
    strip.append(night);
  }
  return strip;
}
