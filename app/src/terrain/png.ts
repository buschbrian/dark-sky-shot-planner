/**
 * Decodes an AWS Terrain Tile (terrarium PNG) to metres. Done by hand rather
 * than through a canvas: browsers that resist fingerprinting add noise to
 * canvas pixels, and one step in the red channel is 256 m.
 */

export interface ElevationTile {
  /** Pixels along one side. */
  size: number;
  /** Metres above sea level, row by row from the north-west corner. */
  meters: Float32Array;
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export async function decodeTerrarium(png: Uint8Array): Promise<ElevationTile> {
  if (SIGNATURE.some((b, i) => png[i] !== b)) throw new Error("terrain tile is not a PNG");
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let size = 0;
  let channels = 0;
  const idat: Uint8Array[] = [];
  for (let i = 8; i + 8 <= png.length; ) {
    const length = view.getUint32(i);
    const type = String.fromCharCode(...png.subarray(i + 4, i + 8));
    if (type === "IHDR") {
      size = view.getUint32(i + 8);
      const [depth, color, , , interlace] = png.subarray(i + 16, i + 21);
      const square = view.getUint32(i + 12) === size;
      if (!square || depth !== 8 || interlace !== 0 || (color !== 2 && color !== 6)) {
        throw new Error("terrain tile has an unexpected PNG format");
      }
      channels = color === 2 ? 3 : 4;
    } else if (type === "IDAT") {
      idat.push(png.subarray(i + 8, i + 8 + length));
    }
    i += 12 + length;
  }
  const raw = await inflate(idat);
  const stride = size * channels;
  if (!size || raw.length !== size * (stride + 1)) throw new Error("terrain tile is incomplete");

  const meters = new Float32Array(size * size);
  let above: Uint8Array = new Uint8Array(stride);
  for (let y = 0; y < size; y++) {
    const start = y * (stride + 1);
    const row = raw.subarray(start + 1, start + 1 + stride);
    unfilter(raw[start]!, row, above, channels);
    for (let x = 0; x < size; x++) {
      const o = x * channels;
      meters[y * size + x] = row[o]! * 256 + row[o + 1]! + row[o + 2]! / 256 - 32768;
    }
    above = row;
  }
  return { size, meters };
}

async function inflate(parts: Uint8Array[]): Promise<Uint8Array> {
  const stream = new Blob(parts as BlobPart[]).stream();
  const out = stream.pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(out).arrayBuffer());
}

/** Undo a PNG row filter in place (PNG specification, section 9). */
function unfilter(filter: number, row: Uint8Array, above: Uint8Array, channels: number): void {
  if (filter > 4) throw new Error("terrain tile has an unknown PNG filter");
  for (let x = 0; x < row.length; x++) {
    const a = x >= channels ? row[x - channels]! : 0;
    const b = above[x]!;
    const c = x >= channels ? above[x - channels]! : 0;
    let predicted = 0;
    if (filter === 1) predicted = a;
    else if (filter === 2) predicted = b;
    else if (filter === 3) predicted = (a + b) >> 1;
    else if (filter === 4) {
      const pa = Math.abs(b - c);
      const pb = Math.abs(a - c);
      const pc = Math.abs(a + b - 2 * c);
      predicted = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    }
    row[x] = row[x]! + predicted; // wraps at 256
  }
}
