/**
 * Keyless, proxy-free cloud/sky-cover forecast for one point, fetched
 * client-side on demand from Open-Meteo. No key; no server involvement.
 */

export interface HourlyCloud {
  timeUtc: string;
  /** Total sky cover, percent 0-100. */
  cloudCover: number;
}

export interface CloudForecast {
  hourly: HourlyCloud[];
  /** Human-readable model attribution shown next to the numbers. */
  attribution: string;
}

export async function fetchCloudForecast(
  lat: number,
  lon: number,
): Promise<CloudForecast> {
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    "&hourly=cloud_cover&cloud_cover_unit=percentage&forecast_days=3&timezone=UTC";
  const res = await fetch(url);
  if (!res.ok) throw new Error(`open-meteo ${res.status}`);
  const body = (await res.json()) as {
    hourly?: { time?: string[]; cloud_cover?: number[] };
  };
  const times = body.hourly?.time ?? [];
  const cover = body.hourly?.cloud_cover ?? [];
  const hourly: HourlyCloud[] = times.map((t, i) => ({
    timeUtc: t,
    cloudCover: cover[i] ?? 0,
  }));
  return { hourly, attribution: "Open-Meteo (ECMWF/GFS blend), fetched just now" };
}

const HALF_HOUR_MS = 30 * 60_000;

/**
 * Average cloud cover over one or more UTC windows (the moon-free windows),
 * null when the forecast does not cover them. Each hourly value stands for
 * the half hour either side of it, so a window shorter than an hour still
 * gets its nearest hour; an hour inside two windows counts once.
 */
export function averageCloudCover(
  forecast: CloudForecast,
  windows: readonly { start: Date; end: Date }[],
): number | null {
  const inRange = forecast.hourly.filter((h) => {
    const t = new Date(`${h.timeUtc}Z`).getTime();
    return windows.some(
      (w) => t >= w.start.getTime() - HALF_HOUR_MS && t < w.end.getTime() + HALF_HOUR_MS,
    );
  });
  if (!inRange.length) return null;
  return Math.round(inRange.reduce((a, h) => a + h.cloudCover, 0) / inRange.length);
}
