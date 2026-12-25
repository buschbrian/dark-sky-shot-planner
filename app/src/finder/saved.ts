/** Spots the reader saved, kept in this browser only. */

export interface SavedSpot {
  name: string;
  latitude: number;
  longitude: number;
}

const KEY = "saved-spots";

export function loadSaved(): SavedSpot[] {
  try {
    return parseSaved(localStorage.getItem(KEY));
  } catch {
    return []; // storage blocked
  }
}

export function parseSaved(raw: string | null): SavedSpot[] {
  let data: unknown;
  try {
    data = JSON.parse(raw ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  return data.filter(
    (s): s is SavedSpot =>
      typeof s?.name === "string" &&
      Number.isFinite(s.latitude) &&
      Number.isFinite(s.longitude) &&
      Math.abs(s.latitude) <= 90 &&
      Math.abs(s.longitude) <= 180,
  );
}

/** False when the browser refused to store it. */
export function storeSaved(spots: readonly SavedSpot[]): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(spots));
    return true;
  } catch {
    return false;
  }
}

/** Within about 100 m counts as the same spot. */
export function sameSpot(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
): boolean {
  return Math.abs(a.latitude - b.latitude) < 0.001 && Math.abs(a.longitude - b.longitude) < 0.001;
}
