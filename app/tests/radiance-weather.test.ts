import { describe, expect, it } from "vitest";

import { averageCloudCover, type CloudForecast } from "../src/weather/openmeteo";
import { glowLabel, sampleGlow, type SkyGlowGrid } from "../src/radiance";

const grid: SkyGlowGrid = {
  source_year: 2025,
  west: -112,
  south: 38,
  east: -110,
  north: 40,
  rows: [
    [80, 40, 0],
    [60, 30, 5],
    [20, 10, 2],
  ],
};

describe("sampleGlow", () => {
  it("returns null outside the grid", () => {
    expect(sampleGlow(grid, 41, -111)).toBeNull();
    expect(sampleGlow(grid, 39, -113)).toBeNull();
  });

  it("samples the nearest cell", () => {
    expect(sampleGlow(grid, 39.9, -111.9)).toBe(80);
    expect(sampleGlow(grid, 38.1, -110.1)).toBe(2);
  });
});

describe("glowLabel", () => {
  const config = {
    sky_glow: {
      noticeable_index: 1,
      breakpoints: [
        { index: 0, label: "Very dark" },
        { index: 1, label: "Some city glow" },
        { index: 40, label: "City sky" },
      ],
    },
  };

  it("takes the highest breakpoint reached", () => {
    expect(glowLabel(0, config)).toBe("Very dark");
    expect(glowLabel(0.99, config)).toBe("Very dark");
    expect(glowLabel(1, config)).toBe("Some city glow");
    expect(glowLabel(900, config)).toBe("City sky");
  });
});

describe("averageCloudCover", () => {
  const forecast: CloudForecast = {
    fetchedAt: new Date(0),
    hourly: [
      { timeUtc: "2026-08-22T03:00:00", cloudCover: 10 },
      { timeUtc: "2026-08-22T04:00:00", cloudCover: 30 },
      { timeUtc: "2026-08-22T05:00:00", cloudCover: 50 },
      { timeUtc: "2026-08-23T04:00:00", cloudCover: 90 },
    ],
  };

  const win = (start: string, end: string) => ({ start: new Date(start), end: new Date(end) });

  it("averages only hours inside the window", () => {
    const avg = averageCloudCover(forecast, [win("2026-08-22T02:40:00Z", "2026-08-22T05:20:00Z")]);
    expect(avg).toBe(30);
  });

  it("averages over every moon-free window and skips the moonlit gap between them", () => {
    const split: CloudForecast = {
      fetchedAt: new Date(0),
      hourly: [
        { timeUtc: "2026-08-22T03:00:00", cloudCover: 0 },
        { timeUtc: "2026-08-22T04:00:00", cloudCover: 100 }, // moon up: not part of the answer
        { timeUtc: "2026-08-22T05:00:00", cloudCover: 20 },
      ],
    };
    const avg = averageCloudCover(split, [
      win("2026-08-22T02:50:00Z", "2026-08-22T03:20:00Z"),
      win("2026-08-22T04:45:00Z", "2026-08-22T05:10:00Z"),
    ]);
    expect(avg).toBe(10);
  });

  it("gives a window shorter than an hour its nearest hour", () => {
    expect(averageCloudCover(forecast, [win("2026-08-22T03:50:00Z", "2026-08-22T04:10:00Z")])).toBe(30);
  });

  it("does not count a missing hour as clear sky", () => {
    const gap: CloudForecast = {
      fetchedAt: new Date(0),
      hourly: [
        { timeUtc: "2026-08-22T03:00:00", cloudCover: 80 },
        { timeUtc: "2026-08-22T04:00:00", cloudCover: null },
        { timeUtc: "2026-08-22T05:00:00", cloudCover: 80 },
      ],
    };
    expect(averageCloudCover(gap, [win("2026-08-22T03:00:00Z", "2026-08-22T05:00:00Z")])).toBeNull();
    // The forecast stops partway through the night.
    expect(
      averageCloudCover(forecast, [win("2026-08-22T03:00:00Z", "2026-08-22T09:00:00Z")]),
    ).toBeNull();
  });

  it("returns null when data does not cover the window", () => {
    expect(
      averageCloudCover(forecast, [win("2027-01-01T00:00:00Z", "2027-01-01T02:00:00Z")]),
    ).toBeNull();
  });
});
