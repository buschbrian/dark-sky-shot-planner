/**
 * Who manages one exact point, asked of the USGS-hosted PAD-US service.
 *
 * PAD-US is a boundary dataset, not a permission system: this reports who
 * manages the land and what PAD-US lists for public access, never that
 * someone may be there or camp there (AGENTS.md invariant 6).
 */

import type { AppConfigJson } from "../config";

const SERVICE =
  "https://services.arcgis.com/v01gqwM5QqNysAAi/arcgis/rest/services/Fee_Managers_PADUS/FeatureServer/0";

export interface LandRecord {
  manager: string;
  /** Taxonomy key, e.g. "federal_blm". */
  classKey: string;
  unit: string | null;
  access: "open" | "restricted" | "closed" | "unknown";
  /** Year of the boundary record; null when PAD-US has none. */
  recordYear: number | null;
}

interface PadusAttributes {
  FeatClass?: string | null;
  Mang_Name?: string | null;
  Unit_Nm?: string | null;
  Pub_Access?: string | null;
  Src_Date?: string | null;
}

const ACCESS: Record<string, LandRecord["access"]> = {
  OA: "open",
  RA: "restricted",
  XA: "closed",
};

/** Records covering the point, parcels before broad boundaries; empty when PAD-US has none. */
export async function fetchLandRecords(
  latitude: number,
  longitude: number,
  codes: AppConfigJson["manager_codes"],
): Promise<LandRecord[]> {
  const params = new URLSearchParams({
    f: "json",
    geometry: `${longitude},${latitude}`,
    geometryType: "esriGeometryPoint",
    inSR: "4326",
    spatialRel: "esriSpatialRelIntersects",
    outFields: "FeatClass,Mang_Name,Unit_Nm,Pub_Access,Src_Date",
    returnGeometry: "false",
  });
  const res = await fetch(`${SERVICE}/query?${params}`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`PAD-US ${res.status}`);
  const body = (await res.json()) as { features?: { attributes: PadusAttributes }[] };
  // ArcGIS reports failures as HTTP 200 with an error object and no features.
  if (!body.features) throw new Error("PAD-US returned an error");
  return parseLandRecords(
    body.features.map((f) => f.attributes),
    codes,
  );
}

export function parseLandRecords(
  rows: readonly PadusAttributes[],
  codes: AppConfigJson["manager_codes"],
): LandRecord[] {
  const seen = new Set<string>();
  const out: LandRecord[] = [];
  const parcelsFirst = [...rows].sort(
    (a, b) => Number(b.FeatClass === "Fee") - Number(a.FeatClass === "Fee"),
  );
  for (const row of parcelsFirst) {
    const code = codes[row.Mang_Name ?? ""];
    const manager = code?.name ?? "Unknown manager";
    if (seen.has(manager)) continue;
    seen.add(manager);
    const year = Number((row.Src_Date ?? "").slice(0, 4));
    out.push({
      manager,
      classKey: code?.class ?? "unknown",
      unit: row.Unit_Nm?.trim() || null,
      access: ACCESS[row.Pub_Access ?? ""] ?? "unknown",
      recordYear: year > 1900 ? year : null,
    });
  }
  return out;
}

const ACCESS_TEXT: Record<LandRecord["access"], string> = {
  open: "Listed as open to the public.",
  restricted: "Listed as restricted: a permit, fee or season may apply.",
  closed: "Listed as closed to the public.",
  unknown: "Public access is not recorded.",
};

export function landText(records: readonly LandRecord[]): string {
  const [first, ...others] = records;
  if (!first) {
    return "No public land recorded here. Treat it as private until you confirm otherwise.";
  }
  const name = first.unit ? `${first.unit} (${first.manager})` : first.manager;
  const also = others.length ? ` Also mapped here: ${others.map((o) => o.manager).join(", ")}.` : "";
  const dated = first.recordYear ? `, boundary dated ${first.recordYear}` : "";
  return `${name}. ${ACCESS_TEXT[first.access]}${also} Check night access with the manager. Source: PAD-US 4.1${dated}.`;
}
