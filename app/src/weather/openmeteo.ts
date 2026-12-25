/**
 * Keyless, proxy-free cloud-cover forecast, fetched client-side on demand
 * from Open-Meteo. No key; no server involvement.
 */

export interface HourlyCloud {
  timeUtc: string;
  /** Total sky cover, percent 0-100; null where the model has no value. */
  cloudCover: number | null;
}

export interface CloudForecast {
  hourly: HourlyCloud[];
  fetchedAt: Date;
}

/** The furthest ahead Open-Meteo forecasts. */
export const MAX_FORECAST_DAYS = 16;
const CACHE_MS = 30 * 60_000;
const cache = new Map<string, { at: number; forecasts: Promise<CloudForecast[]> }>();

interface HourlyJson {
  hourly?: { time?: string[]; cloud_cover?: (number | null)[] };
}

/** One forecast per site, in order, from a single request. */
export function fetchCloudForecasts(
  sites: readonly { latitude: number; longitude: number }[],
  days = MAX_FORECAST_DAYS,
): Promise<CloudForecast[]> {
  if (sites.length === 0) return Promise.resolve([]);
  const url =
    "https://api.open-meteo.com/v1/forecast" +
    `?latitude=${sites.map((s) => s.latitude.toFixed(4)).join(",")}` +
    `&longitude=${sites.map((s) => s.longitude.toFixed(4)).join(",")}` +
    `&hourly=cloud_cover&forecast_days=${days}&timezone=UTC`;
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.forecasts;
  const forecasts = request(url, sites.length);
  cache.set(url, { at: Date.now(), forecasts });
  forecasts.catch(() => cache.delete(url));
  return forecasts;
}

async function request(url: string, expected: number): Promise<CloudForecast[]> {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`open-meteo ${res.status}`);
  const body = (await res.json()) as HourlyJson | HourlyJson[];
  // One site comes back as an object, several as an array.
  const list = Array.isArray(body) ? body : [body];
  if (list.length !== expected) throw new Error("open-meteo: unexpected number of forecasts");
  const fetchedAt = new Date();
  return list.map((b) => ({
    fetchedAt,
    hourly: (b.hourly?.time ?? []).map((timeUtc, i) => ({
      timeUtc,
      cloudCover: b.hourly?.cloud_cover?.[i] ?? null,
    })),
  }));
}

const HALF_HOUR_MS = 30 * 60_000;
const HOUR_MS = 2 * HALF_HOUR_MS;

/**
 * Average cloud cover over one or more UTC windows (the moon-free windows).
 * Each hourly value stands for the half hour either side of it, so a window
 * shorter than an hour still gets its nearest hour; an hour inside two
 * windows counts once. Null when any hour is missing: a gap is not clear sky.
 */
export function averageCloudCover(
  forecast: CloudForecast,
  windows: readonly { start: Date; end: Date }[],
): number | null {
  const byHour = new Map(
    forecast.hourly.map((h) => [Date.parse(`${h.timeUtc}Z`), h.cloudCover] as const),
  );
  const hours = new Set<number>();
  for (const w of windows) {
    const first = Math.ceil((w.start.getTime() - HALF_HOUR_MS) / HOUR_MS) * HOUR_MS;
    for (let t = first; t < w.end.getTime() + HALF_HOUR_MS; t += HOUR_MS) hours.add(t);
  }
  if (hours.size === 0) return null;
  let sum = 0;
  for (const t of hours) {
    const cover = byHour.get(t);
    if (cover === undefined || cover === null) return null;
    sum += cover;
  }
  return Math.round(sum / hours.size);
}
