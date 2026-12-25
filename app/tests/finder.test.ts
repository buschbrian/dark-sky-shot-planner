import { describe, expect, it } from "vitest";

import { nightsFrom, rankPlaces, skyNight, type Place, type SkyNight } from "../src/finder/rank";
import { parseSaved } from "../src/finder/saved";
import { matchPlace, parseCoordinates } from "../src/finder/search";
import type { CloudForecast } from "../src/weather/openmeteo";

const place = (name: string, glow: number | null = 0): Place => ({
  name,
  latitude: 38,
  longitude: -110,
  saved: false,
  glow,
});

/** A night with `minutes` of dark time from 03:00 UTC. */
const night = (date: string, minutes: number, coreMinutes = 0): SkyNight => {
  const start = new Date(`${date}T03:00:00Z`);
  return {
    date,
    darkMinutes: minutes,
    coreMinutes,
    windows: minutes ? [{ start, end: new Date(start.getTime() + minutes * 60_000), minutes }] : [],
  };
};

const cloudy = (pct: number, dates: string[]): CloudForecast => ({
  fetchedAt: new Date(0),
  hourly: dates.flatMap((d) =>
    Array.from({ length: 24 }, (_, h) => ({
      timeUtc: `${d}T${String(h).padStart(2, "0")}:00`,
      cloudCover: pct,
    })),
  ),
});

const names = (r: ReturnType<typeof rankPlaces>): string[] => r.places.map((p) => p.place.name);
const D = ["2026-12-26", "2026-12-27"];

describe("nightsFrom", () => {
  it("counts forward from the start, or keeps only Friday and Saturday nights", () => {
    expect(nightsFrom("2026-12-30", 3, false)).toEqual(["2026-12-30", "2026-12-31", "2027-01-01"]);
    expect(nightsFrom("2026-12-25", 7, true)).toEqual(["2026-12-25", "2026-12-26"]);
  });
});

describe("rankPlaces", () => {
  it("lets clouds outweigh a longer night", () => {
    const r = rankPlaces(
      [
        { place: place("Cloudy"), nights: [night(D[0]!, 600)], forecast: cloudy(90, D) },
        { place: place("Clear"), nights: [night(D[0]!, 400)], forecast: cloudy(5, D) },
      ],
      1,
    );
    expect(r.usesClouds).toBe(true);
    expect(names(r)).toEqual(["Clear", "Cloudy"]);
  });

  it("ignores clouds entirely when one place has no forecast", () => {
    const r = rankPlaces(
      [
        { place: place("Longer"), nights: [night(D[0]!, 600)], forecast: cloudy(90, D) },
        { place: place("Unknown"), nights: [night(D[0]!, 400)], forecast: null },
      ],
      1,
    );
    expect(r.usesClouds).toBe(false);
    expect(names(r)).toEqual(["Longer", "Unknown"]);
  });

  it("ranks by the Milky Way core once it is in season", () => {
    const r = rankPlaces(
      [
        { place: place("Long dark"), nights: [night(D[0]!, 600, 40)], forecast: null },
        { place: place("Long core"), nights: [night(D[0]!, 300, 200)], forecast: null },
      ],
      1,
    );
    expect(r.target).toBe("core");
    expect(names(r)).toEqual(["Long core", "Long dark"]);
  });

  it("breaks near ties by darkness and lists glowing places last", () => {
    const r = rankPlaces(
      [
        { place: place("City", 15), nights: [night(D[0]!, 640)], forecast: null },
        { place: place("Dim", 0.4), nights: [night(D[0]!, 605)], forecast: null },
        { place: place("Darkest", 0.01), nights: [night(D[0]!, 600)], forecast: null },
      ],
      1,
    );
    expect(names(r)).toEqual(["Darkest", "Dim", "City"]);
  });

  it("picks each place's best night, or none when the moon never leaves", () => {
    const r = rankPlaces(
      [
        { place: place("A"), nights: [night(D[0]!, 100), night(D[1]!, 300)], forecast: null },
        { place: place("B"), nights: [night(D[0]!, 0), night(D[1]!, 0)], forecast: null },
      ],
      1,
    );
    expect(r.places.map((p) => p.best?.date ?? null)).toEqual([D[1], null]);
  });
});

describe("skyNight", () => {
  it("has hours of core in June at new moon and none in December", () => {
    expect(skyNight(38.4, -110, "2026-06-15", 12).coreMinutes).toBeGreaterThan(200);
    expect(skyNight(38.4, -110, "2026-12-08", 12).coreMinutes).toBe(0);
  });
});

describe("place search", () => {
  const places = [{ name: "Arches National Park" }, { name: "Great Basin National Park" }];

  it("reads coordinates with a comma or a space", () => {
    expect(parseCoordinates("38.53, -109.90")).toMatchObject({ latitude: 38.53, longitude: -109.9 });
    expect(parseCoordinates("38.53 -109.90")).toMatchObject({ latitude: 38.53, longitude: -109.9 });
    expect(parseCoordinates("138, -109")).toBeNull();
    expect(parseCoordinates("Moab")).toBeNull();
  });

  it("matches a name only when it is unambiguous", () => {
    expect(matchPlace("arches", places)?.name).toBe("Arches National Park");
    expect(matchPlace("national park", places)).toBeNull();
  });
});

describe("saved spots", () => {
  it("drops anything malformed", () => {
    const ok = { name: "Camp", latitude: 38, longitude: -110 };
    expect(parseSaved(JSON.stringify([ok, { name: "x" }, null, 3]))).toEqual([ok]);
    expect(parseSaved("{not json")).toEqual([]);
    expect(parseSaved(null)).toEqual([]);
  });
});
