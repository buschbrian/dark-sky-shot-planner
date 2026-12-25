import { describe, expect, it } from "vitest";

import { landText, parseLandRecords } from "../src/land/padus";

const codes = {
  NPS: { name: "National Park Service", class: "federal_nps" },
  BLM: { name: "Bureau of Land Management", class: "federal_blm" },
  TRIB: { name: "Tribal land", class: "tribal" },
};

describe("PAD-US point records", () => {
  it("names the unit, manager, listed access and record age", () => {
    const text = landText(
      parseLandRecords(
        [{ FeatClass: "Fee", Mang_Name: "NPS", Unit_Nm: "Canyonlands National Park", Pub_Access: "OA", Src_Date: "2022/01/01" }],
        codes,
      ),
    );
    expect(text).toContain("Canyonlands National Park (National Park Service)");
    expect(text).toContain("Listed as open to the public");
    expect(text).toContain("dated 2022");
    expect(text).not.toMatch(/camp/i);
  });

  it("puts the parcel before a broad boundary and mentions both", () => {
    const records = parseLandRecords(
      [
        { FeatClass: "Proclamation", Mang_Name: "TRIB", Unit_Nm: "Reservation" },
        { FeatClass: "Fee", Mang_Name: "BLM", Unit_Nm: "National Public Lands", Pub_Access: "OA" },
      ],
      codes,
    );
    expect(records.map((r) => r.manager)).toEqual(["Bureau of Land Management", "Tribal land"]);
    expect(landText(records)).toContain("Also mapped here: Tribal land.");
  });

  it("never reads an empty result or an unknown code as permission", () => {
    expect(landText([])).toMatch(/Treat it as private/);
    const [record] = parseLandRecords([{ Mang_Name: "ZZZ" }], codes);
    expect(record).toMatchObject({ manager: "Unknown manager", access: "unknown", recordYear: null });
  });
});
