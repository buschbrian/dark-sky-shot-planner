/** Turns what someone typed into a point: coordinates, a listed place, or a town. */

export interface Point {
  latitude: number;
  longitude: number;
  name: string | null;
}

export function parseCoordinates(text: string): Point | null {
  const m = text.match(/^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (!m) return null;
  const latitude = Number(m[1]);
  const longitude = Number(m[2]);
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { latitude, longitude, name: null };
}

/** An exact name, or the only name containing the text. */
export function matchPlace<T extends { name: string }>(text: string, places: readonly T[]): T | null {
  const q = text.trim().toLowerCase();
  if (!q) return null;
  const exact = places.find((p) => p.name.toLowerCase() === q);
  if (exact) return exact;
  const partial = places.filter((p) => p.name.toLowerCase().includes(q));
  return partial.length === 1 ? partial[0]! : null;
}

interface GeocodeJson {
  results?: { name: string; admin1?: string; latitude: number; longitude: number }[];
}

/** First US match inside `bbox` from Open-Meteo's keyless geocoder; null when there is none. */
export async function geocode(
  text: string,
  bbox: { west: number; south: number; east: number; north: number },
): Promise<Point | null> {
  const params = new URLSearchParams({ name: text.trim(), count: "20", countryCode: "US" });
  const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?${params}`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`geocoding ${res.status}`);
  const { results = [] } = (await res.json()) as GeocodeJson;
  const hit = results.find(
    (r) =>
      r.longitude >= bbox.west &&
      r.longitude <= bbox.east &&
      r.latitude >= bbox.south &&
      r.latitude <= bbox.north,
  );
  if (!hit) return null;
  return {
    latitude: hit.latitude,
    longitude: hit.longitude,
    name: hit.admin1 ? `${hit.name}, ${hit.admin1}` : hit.name,
  };
}
