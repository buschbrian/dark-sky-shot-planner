import { describe, expect, it } from "vitest";

import { eveningOf, tonightIso } from "../src/state/tonight";
import { clock, dateInZone, instantInZone, siteZone, weekday } from "../src/time/zone";

const MOAB = { latitude: 38.57, longitude: -109.55, zone: "America/Denver" };

describe("site time zone", () => {
  it("separates Arizona from Utah in summer", () => {
    expect(siteZone(38.57, -109.55)).toBe("America/Denver");
    expect(siteZone(35.2, -111.65)).toBe("America/Phoenix");
    const when = new Date("2026-07-15T06:00:00Z");
    expect(clock(when, "America/Denver")).toMatch(/^12:00/);
    expect(clock(when, "America/Phoenix")).toMatch(/^11:00/);
  });

  it("places an evening by the site's clocks, on both sides of a clock change", () => {
    expect(instantInZone("2026-07-15", 21, "America/Denver").toISOString()).toBe("2026-07-16T03:00:00.000Z");
    expect(instantInZone("2026-12-15", 21, "America/Denver").toISOString()).toBe("2026-12-16T04:00:00.000Z");
    expect(instantInZone("2026-11-01", 21, "America/Denver").toISOString()).toBe("2026-11-02T04:00:00.000Z");
    expect(eveningOf("2026-07-15", "America/Phoenix").toISOString()).toBe("2026-07-16T04:00:00.000Z");
  });

  it("reads dates and weekdays without the browser's zone", () => {
    expect(dateInZone(new Date("2026-12-26T02:00:00Z"), "America/Denver")).toBe("2026-12-25");
    expect(weekday("2026-12-25")).toBe(5);
  });
});

describe("tonightIso", () => {
  it("keeps today's date in the evening, when the UTC date has moved on", () => {
    expect(tonightIso(new Date("2026-12-26T01:30:00Z"), MOAB)).toBe("2026-12-25"); // 6:30 PM
  });

  it("keeps the night in progress after midnight, until dawn", () => {
    expect(tonightIso(new Date("2026-12-26T09:00:00Z"), MOAB)).toBe("2026-12-25"); // 2 AM on the 26th
    expect(tonightIso(new Date("2026-12-26T16:00:00Z"), MOAB)).toBe("2026-12-26"); // 9 AM
  });

  it("handles a summer night with no astronomical darkness", () => {
    const glacier = { latitude: 48.99, longitude: -114, zone: "America/Denver" };
    expect(tonightIso(new Date("2026-06-21T07:00:00Z"), glacier)).toBe("2026-06-20"); // 1 AM
    expect(tonightIso(new Date("2026-06-21T18:00:00Z"), glacier)).toBe("2026-06-21");
  });
});
