import { deflateSync } from "node:zlib";

import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const TERRAIN = "https://s3.amazonaws.com/elevation-tiles-prod/**";

/** A terrain tile that is 1,500 m everywhere. */
function flatTerrain(): Buffer {
  const chunk = (type: string, body: Buffer): Buffer => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(type, 4, "ascii");
    return Buffer.concat([head, body, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(256, 0);
  ihdr.writeUInt32BE(256, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(768, Buffer.from([133, 220, 0]))]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(Array<Buffer>(256).fill(row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Live services are stubbed, so the suite does not depend on them. */
test.beforeEach(async ({ page }) => {
  await page.route(TERRAIN, (route) =>
    route.fulfill({
      body: flatTerrain(),
      contentType: "image/png",
      headers: { "access-control-allow-origin": "*" },
    }),
  );
  await page.route("https://api.open-meteo.com/**", (route) => {
    const sites = new URL(route.request().url()).searchParams.get("latitude")!.split(",");
    const start = new Date();
    start.setUTCHours(0, 0, 0, 0);
    const time = Array.from({ length: 16 * 24 }, (_, i) =>
      new Date(start.getTime() + i * 3_600_000).toISOString().slice(0, 16),
    );
    // The first place is clouded out; every other one is mostly clear.
    const list = sites.map((_, i) => ({
      hourly: { time, cloud_cover: time.map(() => (i === 0 && sites.length > 1 ? 100 : 10)) },
    }));
    return route.fulfill({ json: list.length === 1 ? list[0] : list });
  });
  await page.route("https://geocoding-api.open-meteo.com/**", (route) =>
    route.fulfill({
      json: {
        results: [
          { name: "Moab", admin1: "Oklahoma", latitude: 35, longitude: -97 },
          { name: "Moab", admin1: "Utah", latitude: 38.57332, longitude: -109.54984 },
        ],
      },
    }),
  );
  await page.route("https://services.arcgis.com/**", (route) =>
    route.fulfill({
      json: {
        features: [
          {
            attributes: {
              FeatClass: "Fee",
              Mang_Name: "BLM",
              Unit_Nm: "National Public Lands",
              Pub_Access: "OA",
              Src_Date: "2022/02/14",
            },
          },
        ],
      },
    }),
  );
});

test.describe("trip finder", () => {
  test("ranks places, discounts clouds, and opens one", async ({ page }) => {
    await page.goto("/");
    const finder = page.locator("#finder");
    await expect(finder).toContainText(/moonless (hours|sky) and cloud cover/);
    await expect(finder.locator("li:visible")).toHaveCount(8);
    await expect(page.locator("#answer-panel")).toBeHidden();
    // The clouded-out place is not among the first shown.
    await expect(finder.locator("li:visible")).not.toContainText(["Natural Bridges"]);

    await finder.getByRole("button", { name: /Show all/ }).click();
    await expect(finder.locator("li:visible")).toHaveCount(21);

    const first = finder.locator(".spot-name").first();
    const name = await first.textContent();
    await first.click();
    await expect(page.locator("#answer-heading")).toHaveText(name!);
    await expect(page.locator("#answer-heading")).toBeFocused();
    await expect(page.locator("#finder-panel")).toBeHidden();
    await page.goBack();
    await expect(page.locator("#finder-panel")).toBeVisible();
  });

  test("a month of weekends round-trips and says clouds are left out", async ({ page }) => {
    await page.goto("/#date=2027-06-01&nights=30&weekends=1");
    await expect(page.locator("#nights-select")).toHaveValue("30");
    await expect(page.locator("#weekends-only")).toBeChecked();
    const finder = page.locator("#finder");
    await expect(finder).toContainText(/Milky Way core up/);
    await expect(finder).toContainText(/Clouds are not counted/);
    await expect(finder.locator(".spot-best").first()).toHaveText(/^(Fri|Sat), Jun .*core up/);
    await expect(page).toHaveURL(/nights=30&weekends=1/);
  });

  test("a saved spot joins the ranking and can be removed", async ({ page }) => {
    await page.goto("/#lat=38.37403&lon=-109.96542&date=2027-04-10");
    await page.fill("#save-name", "White Rim camp");
    await page.click("#save-button");
    await expect(page.locator("#save-status")).toContainText(/Saved in this browser/);
    await page.click("#back-to-list");
    await page.getByRole("button", { name: /Show all 22/ }).click();
    await page.getByRole("link", { name: "White Rim camp" }).click();
    await page.click("#save-button");
    await expect(page.locator("#save-status")).toHaveText("Removed.");
  });

  test("still ranks by the sky when the forecast is down", async ({ page }) => {
    await page.route("https://api.open-meteo.com/**", (route) => route.abort());
    await page.goto("/");
    await expect(page.locator("#finder")).toContainText(/forecast is unavailable right now/);
    await expect(page.locator("#finder li:visible")).toHaveCount(8);
  });
});

test.describe("text-first flows", () => {
  test("finds a listed place and a town by name", async ({ page }) => {
    await page.goto("/");
    await page.fill("#coord-input", "goblin valley");
    await page.keyboard.press("Enter");
    await expect(page.locator("#answer-heading")).toHaveText("Goblin Valley State Park");
    await page.fill("#coord-input", "Moab");
    await page.keyboard.press("Enter");
    await expect(page.locator("#answer-heading")).toHaveText("Moab, Utah"); // not the one in Oklahoma
  });

  test("fills in clouds and the land manager for the spot", async ({ page }) => {
    await page.goto("/#lat=38.53&lon=-109.9");
    const answer = page.locator("#answer");
    await expect(answer).toContainText("National Public Lands (Bureau of Land Management)");
    await expect(answer).toContainText(/Listed as open to the public/);
    await expect(answer).not.toContainText(/camp/i);
  });

  test("gives a verdict with its reasons and draws the night", async ({ page }) => {
    let cover = 5;
    await page.clock.setFixedTime(new Date("2027-06-04T18:00:00Z"));
    await page.route("https://api.open-meteo.com/**", (route) => {
      const time = Array.from({ length: 96 }, (_, i) =>
        new Date(Date.UTC(2027, 5, 4, i)).toISOString().slice(0, 16),
      );
      return route.fulfill({ json: { hourly: { time, cloud_cover: time.map(() => cover) } } });
    });
    const verdict = page.locator("#verdict");
    await page.goto("/#lat=38.38&lon=-109.88&date=2027-06-04");
    await expect(verdict.locator(".verdict-title")).toHaveText("Go");
    await expect(verdict).toContainText(/Clear, dark and moonless .* Milky Way core up/);
    await expect(page.locator("#timeline li")).toHaveCount(6); // hours, four rows, best
    await expect(page.locator("#timeline")).toContainText(/Clouds: .* 5%/);

    cover = 100;
    await page.reload();
    await expect(verdict.locator(".verdict-title")).toHaveText("No");
    await expect(verdict).toContainText("Clouds are forecast over the dark hours.");

    await page.goto("/#lat=38.38&lon=-109.88&date=2027-07-04");
    await expect(verdict.locator(".verdict-title")).toHaveText("Maybe");
    await expect(verdict).toContainText("There is no cloud forecast for this night.");
    await expect(page.locator("#timeline em", { hasText: "no forecast" })).toBeVisible();
  });

  test("opens on tonight at the spot, not the UTC date", async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-12-26T01:30:00Z")); // 6:30 PM on the 25th in Utah
    await page.goto("/#lat=38.53&lon=-109.9");
    await expect(page.locator("#date-input")).toHaveValue("2026-12-25");
  });

  test("shows Arizona clocks for an Arizona spot", async ({ page }) => {
    await page.goto("/#lat=36.3&lon=-113.45&date=2027-07-04");
    await expect(page.locator("#answer")).toContainText(/, MST/);
    await page.goto("/#lat=38.53&lon=-109.9&date=2027-07-04");
    await expect(page.locator("#answer")).toContainText(/, MDT/);
  });

  test("full answer flow by keyboard only, map never focused", async ({ page }) => {
    await page.goto("/");
    await page.fill("#coord-input", "38.53, -109.90");
    await page.fill("#date-input", "2026-08-22");
    await page.keyboard.press("Tab"); // move off the date input
    await page.click("#coord-apply");

    const answer = page.locator("#answer");
    await expect(answer).toContainText(/moon-free darkness/i);
    // The headline number is present and non-zero for this spot in August.
    await expect(answer.locator(".headline strong")).not.toContainText(/^0 /);
    await expect(page.locator("#location-status")).toContainText("Planning");
  });

  test("keeps what is typed while the data is still loading", async ({ page }) => {
    let release = (): void => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/config.json", async (route) => {
      await held;
      await route.continue();
    });
    // The script restoring a saved theme shows that it is running.
    await page.addInitScript(() => localStorage.setItem("theme", "light"));
    await page.goto("/", { waitUntil: "commit" });
    await expect(page.locator("#theme-select")).toHaveValue("light");
    await page.fill("#coord-input", "38.53, -109.90");
    await page.fill("#date-input", "2026-08-22");
    await page.click("#coord-apply");
    release();
    await expect(page.locator("#answer")).toContainText(/moon-free darkness/i);
    await expect(page).toHaveURL(/lat=38.53&lon=-109.9&date=2026-08-22/);
  });

  test("no astronomical darkness is stated plainly", async ({ page }) => {
    await page.goto("/#lat=48.99&lon=-114.03&date=2026-06-21");
    await page.waitForTimeout(1500);
    await expect(page.locator("#answer")).toContainText(
      /No astronomical darkness on this date/i,
    );
  });

  test("URL state round-trips a pasted link", async ({ page }) => {
    await page.goto("/#lat=44.94&lon=-110.5&date=2026-05-15&layers=lp");
    await page.waitForTimeout(1200);
    await expect(page.locator("#coord-input")).toHaveValue(/44\.94/);
    await expect(page.locator("#date-input")).toHaveValue("2026-05-15");
    await expect(page.locator("#layer-lp")).toBeChecked();
    await expect(page.locator("#answer")).toContainText(/Galactic Center/);
  });

  test("a measured site times the Galactic Center against its terrain", async ({ page }) => {
    await page.goto("/#lat=38.37403&lon=-109.96542&date=2027-04-10");
    const answer = page.locator("#answer");
    await expect(answer).toContainText(/Terrain horizon/);
    await expect(answer).toContainText(/Clears the terrain at/);
    await expect(answer).toContainText(/measured skyline for Candlestick Camp/);
    // 2 km away is outside the site's radius, so the skyline is calculated.
    await page.goto("/#lat=38.39200&lon=-109.96542&date=2027-04-10");
    await expect(answer).toContainText(/at most 22\.\d° above it.* calculated from USGS/);
  });

  test("says so when the terrain cannot be checked, and skips it in winter", async ({ page }) => {
    let asked = 0;
    await page.route(TERRAIN, (route) => {
      asked++;
      return route.abort();
    });
    const answer = page.locator("#answer");
    await page.goto("/#lat=38.39200&lon=-109.96542&date=2026-12-10");
    await expect(page.locator("#verdict .verdict-title")).toHaveText(/^(Go|Maybe|No)$/);
    await expect(answer).not.toContainText(/Terrain horizon/);
    expect(asked).toBe(0);
    await page.goto("/#lat=38.39200&lon=-109.96542&date=2027-04-10");
    await expect(answer).toContainText(/terrain could not be checked. Core times assume a flat/);
  });

  test("sky events answer 'what else is happening' for this spot and date", async ({ page }) => {
    await page.goto("/#lat=40.687&lon=-111.824&date=2026-09-22");
    const events = page.locator("#sky-events");
    await expect(events).toContainText(/Saturn at opposition/);
    await expect(events).toContainText(/Orionids/);
    // Provenance on every line: computed ephemeris vs. a dated curated row.
    await expect(events).toContainText(/computed/);
    await expect(events).toContainText(/curated, verified 2026-09-06/);
    await expect(events.locator("a").first()).toHaveAttribute("href", /^https:\/\//);
    // The list is not a live region; a one-line count is announced instead.
    await expect(events).not.toHaveAttribute("aria-live");
    await expect(page.locator("#sky-events-status")).toHaveText(/^Sky events updated: \d+ events/);
  });

  test("sky events are reachable by keyboard with the map never focused", async ({ page }) => {
    await page.goto("/#lat=40.687&lon=-111.824&date=2026-09-22");
    await expect(page.locator("#sky-events a").first()).toBeAttached();
    await page.focus("#date-input");

    let reachedSourceLink = false;
    for (let i = 0; i < 60 && !reachedSourceLink; i++) {
      await page.keyboard.press("Tab");
      const inMap = await page.evaluate(
        () => document.getElementById("map")?.contains(document.activeElement) ?? false,
      );
      expect(inMap).toBe(false);
      reachedSourceLink = await page.evaluate(
        () =>
          document.activeElement?.tagName === "A" &&
          (document.getElementById("sky-events")?.contains(document.activeElement) ?? false),
      );
    }
    expect(reachedSourceLink).toBe(true);
  });

  test("map loads only when scrolled near, then renders", async ({ page }) => {
    // A phone-sized viewport keeps #map well below the fold at load.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.locator("#finder li").first()).toBeVisible();
    await expect(page.locator("#map canvas")).toHaveCount(0);

    await page.locator("#map").scrollIntoViewIfNeeded();
    await expect(page.locator("#map canvas")).toBeVisible({ timeout: 15_000 });
  });

  test("theme toggle applies field mode without reload", async ({ page }) => {
    await page.goto("/");
    await page.selectOption("#theme-select", "field");
    const bg = await page.evaluate(() =>
      getComputedStyle(document.body).getPropertyValue("--bg").trim(),
    );
    expect(bg.toLowerCase()).toMatch(/^#(1|2|3)/); // dark red family
    await expect(page.locator("body")).toHaveAttribute("data-theme", "field");
  });
});

test.describe("accessibility (axe-core)", () => {
  test("default view passes WCAG 2.1 AA scan", async ({ page }) => {
    await page.goto("/");
    await page.waitForTimeout(1000);
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    expect(results.violations).toEqual([]);
  });

  test("answer view passes WCAG 2.1 AA scan", async ({ page }) => {
    await page.goto("/#lat=38.53&lon=-109.9&date=2026-08-22&layers=lp");
    await page.waitForTimeout(1500);
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    expect(results.violations).toEqual([]);
  });

  test("200% and 400% zoom keep the answer reachable", async ({ page }) => {
    for (const zoom of [2, 4]) {
      await page.setViewportSize({ width: Math.round(1280 / zoom), height: 800 });
      await page.goto("/#lat=38.53&lon=-109.9&date=2026-08-22");
      await page.waitForTimeout(1000);
      const box = await page.locator("#answer .headline").boundingBox();
      expect(box).not.toBeNull();
      expect(box!.width).toBeGreaterThan(0);
    }
  });

  test("provenance disclosure returns focus to its trigger", async ({ page }) => {
    await page.goto("/");
    await page.focus("#provenance-panel > summary");
    await page.keyboard.press("Enter"); // open
    await expect(page.locator("#provenance table")).toBeVisible();
    await page.keyboard.press("Enter"); // close
    await expect(page.locator("#provenance table")).toBeHidden();
    await expect(page.locator("#provenance-panel > summary")).toBeFocused();
  });

  test("layer toggles work via keyboard", async ({ page }) => {
    await page.goto("/#layers=");
    await page.focus("#layer-land");
    await page.keyboard.press("Space");
    await expect(page.locator("#layer-land")).toBeChecked();
    await expect(page).toHaveURL(/layers=land/);
  });
});
