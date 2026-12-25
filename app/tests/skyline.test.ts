import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { deflateSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { planNight } from "../src/astronomy/planner";
import { coreUp } from "../src/night/hours";
import { decodeTerrarium, type ElevationTile } from "../src/terrain/png";
import {
  angleDeg,
  skylineFn,
  traceSkyline,
  type Ring,
  type TileId,
} from "../src/terrain/skyline";

const CAMP = { latitude: 38.374031, longitude: -109.965416 };
const FROM = 120;
const TO = 240;

const chunk = (type: string, body: Uint8Array): Buffer => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, "ascii");
  return Buffer.concat([head, body, Buffer.alloc(4)]); // the decoder does not check CRCs
};

/** A size x size RGB PNG from already-filtered rows. */
function png(size: number, rows: number[][]): Uint8Array {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", ihdr),
      chunk("IDAT", deflateSync(Buffer.from(rows.flat()))),
      chunk("IEND", new Uint8Array()),
    ]),
  );
}

describe("decodeTerrarium", () => {
  it("undoes every row filter and wraps bytes", async () => {
    // Every pixel is (133, 220, 128): 133 * 256 + 220 + 0.5 - 32768 = 1500.5 m.
    const [r, g, b] = [133, 220, 128];
    const zeros = Array<number>(12).fill(0);
    const half = (v: number): number => v - (v >> 1);
    const size5 = [
      [0, ...Array.from({ length: 5 }, () => [r, g, b]).flat()],
      [1, r, g, b, ...zeros],
      [2, ...zeros, 0, 0, 0],
      [3, half(r), half(g), half(b), ...zeros],
      [4, ...zeros, 0, 0, 0],
    ];
    const tile = await decodeTerrarium(png(5, size5));
    expect([...tile.meters]).toEqual(Array(25).fill(1500.5));
    // Sub filter: 200 + 100 wraps to 44.
    const wrapped = await decodeTerrarium(png(2, [[1, 200, 0, 0, 100, 0, 0], [2, 0, 0, 0, 0, 0, 0]]));
    expect(wrapped.meters[1]).toBe(44 * 256 - 32768);
  });

  it("refuses anything that is not a whole terrarium tile", async () => {
    await expect(decodeTerrarium(new Uint8Array([1, 2, 3]))).rejects.toThrow(/not a PNG/);
    await expect(decodeTerrarium(png(3, [[0, 0, 0, 0]]))).rejects.toThrow(/incomplete/);
  });
});

/** Tiles whose height depends only on latitude. */
const terrain =
  (height: (latitude: number) => number) =>
  ({ z, y }: TileId): Promise<ElevationTile> => {
    const meters = new Float32Array(256 * 256);
    for (let row = 0; row < 256; row++) {
      const north = Math.PI * (1 - (2 * (y + (row + 0.5) / 256)) / 2 ** z);
      meters.fill(height((Math.atan(Math.sinh(north)) * 180) / Math.PI), row * 256, (row + 1) * 256);
    }
    return Promise.resolve({ size: 256, meters });
  };

describe("traceSkyline", () => {
  it("sees a wall at the right height, and nothing over open ground", async () => {
    // 500 m of cliff 3 km to the south.
    const cliff = CAMP.latitude - 3000 / 111_195;
    const load = terrain((latitude) => (latitude < cliff ? 1500 : 1000));
    const [south] = await traceSkyline(CAMP.latitude, CAMP.longitude, 180, 180, load);
    expect(south).toBeGreaterThan(9.1);
    expect(south).toBeLessThan(9.5); // atan(498.3 / 3000) = 9.43°, less one step
    const open = await traceSkyline(CAMP.latitude, CAMP.longitude, 180, 181, terrain(() => 1000));
    expect(Math.max(...open)).toBeLessThanOrEqual(0);
  });

  it("drops far ground below the horizon as the earth curves", () => {
    expect(angleDeg(1000, 1000, 1_000)).toBeCloseTo(0, 1);
    // Half the distance over the refracted earth radius.
    expect(angleDeg(1000, 1000, 80_000)).toBeCloseTo(-0.313, 2);
  });

  it("fails rather than guess when a tile is missing", async () => {
    const load = (id: TileId): Promise<ElevationTile> =>
      id.z === 10 ? Promise.reject(new Error("gone")) : terrain(() => 1000)(id);
    await expect(traceSkyline(CAMP.latitude, CAMP.longitude, 180, 181, load)).rejects.toThrow("gone");
  });

  it("matches the measured Candlestick skyline and its core times", async () => {
    const rings: Ring[] = [
      { zoom: 14, toMeters: 1_000 },
      { zoom: 12, toMeters: 16_000 },
    ];
    const load = ({ z, x, y }: TileId): Promise<ElevationTile> =>
      decodeTerrarium(
        new Uint8Array(readFileSync(resolve(__dirname, `fixtures/terrarium/${z}-${x}-${y}.png`))),
      );
    const calculated = await traceSkyline(CAMP.latitude, CAMP.longitude, FROM, TO, load, rings);
    const measured = readFileSync(
      resolve(__dirname, "../../config/horizon-profiles/candlestick-camp.csv"),
      "utf8",
    )
      .trim()
      .split("\n")
      .slice(1 + FROM, 2 + TO)
      .map((line) => Number(line.split(",")[1]));
    const errors = calculated.map((v, i) => v - measured[i]!);
    const rms = Math.sqrt(errors.reduce((sum, e) => sum + e * e, 0) / errors.length);
    expect(rms).toBeLessThan(0.35); // 0.30° on 2026-12-25
    expect(Math.max(...errors.map(Math.abs))).toBeLessThan(1);

    // What that is worth: when the core clears the rim, through the season.
    for (const month of ["04", "05", "06", "07", "08"]) {
      const { darkness } = planNight({ ...CAMP, eveningUtc: new Date(`2027-${month}-05T03:00:00Z`) });
      const [a, b] = [calculated, measured].map(
        (s) => coreUp(CAMP.latitude, CAMP.longitude, darkness!, 0, skylineFn(FROM, s))[0]!,
      );
      expect(Math.abs(a!.start.getTime() - b!.start.getTime())).toBeLessThanOrEqual(5 * 60_000);
      expect(Math.abs(a!.end.getTime() - b!.end.getTime())).toBeLessThanOrEqual(5 * 60_000);
    }
  });
});

describe("skylineFn", () => {
  it("interpolates inside its arc and is flat outside it", () => {
    const h = skylineFn(120, [2, 4, 6]);
    expect(h(120.5)).toBe(3);
    expect(h(119.9)).toBe(0);
    expect(h(200)).toBe(0);
  });
});
