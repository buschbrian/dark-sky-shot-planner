import "../style.css";

import { horizonFn, siteFor, type HorizonIndexJson } from "./astronomy/horizon";
import { planNight, type NightReport } from "./astronomy/planner";
import {
  fetchCloudForecast,
  averageCloudCover,
  type CloudForecast,
} from "./weather/openmeteo";
import { freshnessOf, FRESHNESS_LABEL, type Freshness } from "./freshness";
import { dataNoticeText } from "./datanotice";
// Type-only: erased at build, so maplibre stays out of the entry chunk.
import type * as MapViewModule from "./map/mapview";
import { dataUrl } from "./paths";
import { classifyRadiance, sampleRadiance, type LowResGrid } from "./radiance";
import { parseUrlState, updateUrlState, type UrlState } from "./state/urlstate";
import { renderAnswer, renderAnswerError } from "./ui/answer";
import { buildSkyEvents, type SkyEventsResult } from "./events/agenda";
import { renderSkyEvents, renderSkyEventsMessage } from "./ui/skyevents";
import type { AppConfigJson, DataStatusJson, ManifestJson } from "./config";

interface AppData {
  /** null when config.json could not be fetched — the app degrades, it does not die. */
  config: AppConfigJson | null;
  radianceGrid: LowResGrid | null;
  lpYear: number | null;
  manifests: Record<string, ManifestJson>;
  /** null when data-status.json is absent (a build that predates it). */
  dataStatus: DataStatusJson | null;
  /** null when horizons/index.json is absent: every spot keeps a flat horizon. */
  horizons: HorizonIndexJson | null;
}

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
};
const input = (id: string): HTMLInputElement => $(id);
const check = (id: string): HTMLInputElement => $(id);

const LAYER_CHECKBOX_IDS = ["layer-lp", "layer-land", "layer-places"] as const;
const LAYER_VALUES = ["lp", "land", "places"] as const;

let appData: AppData | null = null;

/**
 * The map (maplibre-gl + pmtiles, most of the JS) is secondary (AGENTS.md
 * invariant 5), so it is a separate chunk loaded on demand by ensureMap():
 * when #map nears the viewport, a layer is toggled, or a location is set.
 * Null until that chunk has loaded; every map-touching path tolerates null.
 */
type MapModule = typeof MapViewModule;
let mapModule: MapModule | null = null;
let mapLoading: Promise<MapModule | null> | null = null;

/**
 * Sky events depend only on place, date and the reader's timezone (the evening
 * instant and every printed clock time do). Layer toggles and hash round-trips
 * re-run computeAndRender with the same inputs, so the sweep is memoised.
 */
const SKY_EVENTS_CACHE_SIZE = 8;
const skyEventsCache = new Map<string, SkyEventsResult>();
/** Key of the list currently on screen; null when a message is showing. */
let skyEventsShownKey: string | null = null;
/** Bumped on every request so a superseded deferred sweep never paints. */
let skyEventsRequest = 0;
/** Bumped on every answer so a superseded cloud forecast never lands in a newer answer. */
let answerRequest = 0;

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function loadData(): Promise<AppData> {
  // Every artifact is optional at load time. The astronomy — the headline
  // number — is computed in the browser and must keep working even when the
  // published data layers are missing, stale, or half-deployed.
  // The six small artifacts are independent, so fetch them in parallel.
  const manifestDirs = ["light_pollution", "padus", "darksky_places"] as const;
  const [config, dataStatus, horizons, manifestList] = await Promise.all([
    fetchJson<AppConfigJson>(dataUrl("config.json")),
    fetchJson<DataStatusJson>(dataUrl("data-status.json")),
    fetchJson<HorizonIndexJson>(dataUrl("horizons/index.json")),
    Promise.all(
      manifestDirs.map((dir) => fetchJson<ManifestJson>(dataUrl(`${dir}/manifest.json`))),
    ),
  ]);
  const manifests: Record<string, ManifestJson> = {};
  for (const [i, dir] of manifestDirs.entries()) {
    const manifest = manifestList[i];
    // manifest missing: the provenance panel will say so
    if (manifest) manifests[dir] = manifest;
  }
  // brightness row simply won't render when this is absent — and it must not
  // render from a fixture either: a synthetic grid is not a sky-brightness
  // reading, so a fixture build withholds the number rather than fake one.
  const radianceGrid = isFixture(dataStatus, "light_pollution")
    ? null
    : await fetchJson<LowResGrid>(dataUrl("light_pollution/radiance-grid-lowres.json"));
  return {
    config,
    radianceGrid,
    lpYear: config?.radiance_mapping.source_year ?? null,
    manifests,
    dataStatus,
    horizons,
  };
}

function isFixture(status: DataStatusJson | null, layerId: string): boolean {
  return status?.layers[layerId] === "fixture";
}

function currentState(): UrlState {
  let lat: number | null = null;
  let lon: number | null = null;
  const m = input("coord-input").value.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (m?.[1] && m[2]) {
    lat = Number(m[1]);
    lon = Number(m[2]);
  }
  const date = input("date-input").value || null;
  const layers = LAYER_CHECKBOX_IDS.flatMap((id, i) =>
    check(id).checked ? [LAYER_VALUES[i]!] : [],
  );
  return {
    lat,
    lon,
    date,
    layers,
  };
}

function applyState(state: UrlState): void {
  if (state.lat !== null && state.lon !== null) {
    input("coord-input").value = `${state.lat}, ${state.lon}`;
  }
  if (state.date) input("date-input").value = state.date;
  else input("date-input").value = new Date().toISOString().slice(0, 10);
  for (const [i, id] of LAYER_CHECKBOX_IDS.entries()) {
    check(id).checked = state.layers.includes(LAYER_VALUES[i]!);
  }
}

/** The local evening at 21:00 on `isoDate`, as a UTC Date. */
function eveningUtcFor(isoDate: string): Date {
  // Constructed in local time deliberately: "the night of the 22nd" is a
  // local notion. The astronomy math works in UTC internally.
  return new Date(`${isoDate}T21:00:00`);
}

async function computeAndRender(): Promise<void> {
  const request = ++answerRequest;
  const state = currentState();
  updateUrlState(state);
  syncLayers(state.layers);

  const answerEl = $("answer");
  const eventsEl = $("sky-events");
  if (state.lat === null || state.lon === null) {
    renderAnswerError(answerEl, "Enter a location to see the answer.");
    skyEventsRequest++;
    skyEventsShownKey = null;
    renderSkyEventsMessage(
      eventsEl,
      "Enter a location to see what else is happening in the sky within 30 days of this date.",
    );
    return;
  }
  const dateIso = state.date ?? new Date().toISOString().slice(0, 10);

  const horizonSite = siteFor(appData?.horizons ?? null, state.lat, state.lon);
  let report: NightReport;
  try {
    report = planNight({
      latitude: state.lat,
      longitude: state.lon,
      eveningUtc: eveningUtcFor(dateIso),
      ...(horizonSite ? { horizon: horizonFn(horizonSite) } : {}),
    });
  } catch (err) {
    renderAnswerError(answerEl, `Could not compute night plan: ${String(err)}`);
    return;
  }

  const landManager = lookupLandManager(state.lat, state.lon);
  // Without the radiance mapping from config.json a raw radiance number cannot
  // be labelled honestly, so we withhold the row rather than guess at a class.
  const radiance =
    appData?.radianceGrid != null && appData.config != null
      ? sampleRadiance(appData.radianceGrid, state.lat, state.lon)
      : null;

  renderAnswer(answerEl, {
    report,
    lat: state.lat,
    lon: state.lon,
    gcMinAltDeg: appData?.config?.gc_min_useful_altitude_deg ?? 12,
    radianceAtPoint: {
      value: radiance,
      year: appData?.lpYear ?? 0,
      label:
        radiance !== null && appData?.config
          ? classifyRadiance(radiance, appData.config)
          : "unknown",
    },
    landManager,
    cloudPct: null,
    cloudAttribution: null,
    horizonSite,
  });

  // A location is set: the land-manager lookup needs the map, so load it now
  // (after the answer above is on screen; it never waits for the map).
  void ensureMap();

  $("location-status").textContent = `Planning ${state.lat.toFixed(4)}, ${state.lon.toFixed(4)} on ${dateIso}.`;

  // Weather is fetched on demand and updates the answer when it arrives.
  void fetchWeatherAndUpdate(state.lat, state.lon, report, request);

  // The ±30-day sweep is 0.1–0.4 s of ephemeris; it is deferred until the
  // answer above has painted, so the number the user came for never waits.
  await updateSkyEvents(eventsEl, state.lat, state.lon, dateIso);
}

async function updateSkyEvents(
  eventsEl: HTMLElement,
  lat: number,
  lon: number,
  dateIso: string,
): Promise<void> {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const key = `${lat},${lon},${dateIso},${tz}`;
  // Same list already showing (a layer toggle): leave it, and do not
  // re-announce it.
  if (key === skyEventsShownKey) return;

  const request = ++skyEventsRequest;
  const status = $("sky-events-status");
  let result = skyEventsCache.get(key);
  if (!result) {
    skyEventsShownKey = null;
    renderSkyEventsMessage(eventsEl, "Working out what else is in the sky…");
    await afterPaint();
    if (request !== skyEventsRequest) return;
    try {
      result = buildSkyEvents({ latitude: lat, longitude: lon }, eveningUtcFor(dateIso));
    } catch (err) {
      renderSkyEventsMessage(eventsEl, `Sky events unavailable: ${String(err)}`, status);
      return;
    }
    skyEventsCache.set(key, result);
    if (skyEventsCache.size > SKY_EVENTS_CACHE_SIZE) {
      skyEventsCache.delete(skyEventsCache.keys().next().value!);
    }
  }
  if (request !== skyEventsRequest) return;
  renderSkyEvents(eventsEl, result, status);
  skyEventsShownKey = key;
}

/**
 * Resolves once the browser has had a chance to paint. requestAnimationFrame
 * runs just before a paint, so the timeout after it lands just after; the
 * plain timeout covers a hidden tab, where animation frames are paused.
 */
function afterPaint(): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const go = (): void => {
      if (done) return;
      done = true;
      setTimeout(resolve, 0);
    };
    requestAnimationFrame(go);
    setTimeout(go, 100);
  });
}

async function fetchWeatherAndUpdate(
  lat: number,
  lon: number,
  report: NightReport,
  request: number,
): Promise<void> {
  if (!report.moonFreeWindows.length) return;
  let forecast: CloudForecast;
  try {
    forecast = await fetchCloudForecast(lat, lon);
  } catch {
    if (request !== answerRequest) return;
    const status = $("location-status");
    status.textContent += " Cloud forecast unavailable right now.";
    return;
  }
  // A newer location or date has been answered since this fetch began.
  if (request !== answerRequest) return;
  const pct = averageCloudCover(forecast, report.moonFreeWindows);
  if (pct === null) return;
  const dd = document.createElement("dd");
  dd.textContent = `${pct}% average over the moon-free window — ${forecast.attribution}`;
  const dt = document.createElement("dt");
  dt.textContent = "Cloud cover forecast";
  document.querySelector(".answer-grid")?.append(dt, dd);
}

function lookupLandManager(
  lat: number,
  lon: number,
): { label: string; agencyUrl: string | null } | null {
  const map = mapModule?.getMap() ?? null;
  if (!map || !map.getLayer("land-fill") || !appData?.config) return null;
  // Sample PAD-US polygons are not a land manager; never name one from them.
  if (isFixture(appData.dataStatus, "land_ownership")) return null;
  const pt = map.project([lon, lat]);
  const features = map.queryRenderedFeatures([pt.x, pt.y], { layers: ["land-fill"] });
  const key = features[0]?.properties?.manager as string | undefined;
  if (!key) return null;
  const cls = appData.config.manager_taxonomy.find((c) => c.key === key);
  return cls ? { label: cls.label, agencyUrl: agencyUrl(key) } : null;
}

const AGENCY_URLS: Record<string, string> = {
  federal_blm: "https://www.blm.gov/visit",
  federal_usfs: "https://www.fs.usda.gov/recreate",
  federal_nps: "https://www.nps.gov/planyourvisit/",
  federal_other: "https://www.usa.gov/federal-agencies",
  state: "https://www.recreation.gov/",
};

function agencyUrl(key: string): string | null {
  return AGENCY_URLS[key] ?? null;
}

function syncLayers(layers: string[]): void {
  if (!mapModule) return; // applied on the map's load event instead
  for (const id of LAYER_VALUES) mapModule.setLayerVisible(id, layers.includes(id));
}

/**
 * Load and initialise the map once. Safe to call repeatedly; resolves to null
 * if the map chunk cannot be loaded, which costs the user nothing but the map.
 */
function ensureMap(): Promise<MapModule | null> {
  mapLoading ??= import("./map/mapview")
    .then((mod) => {
      const map = mod.initMap($("map"), {
        lp: dataUrl("light_pollution/light-pollution.pmtiles"),
        land: dataUrl("padus/padus.pmtiles"),
        places: dataUrl("darksky_places/darksky-places.geojson"),
      });
      map.on("click", (e) => {
        input("coord-input").value = `${e.lngLat.lat.toFixed(5)}, ${e.lngLat.lng.toFixed(5)}`;
        void computeAndRender();
      });
      // Registered after initMap's own load handler, so the layers exist.
      map.once("load", () => syncLayers(currentState().layers));
      mapModule = mod;
      return mod;
    })
    .catch((err: unknown) => {
      // Chunk failed to load, or no WebGL: lose the map, keep the answer.
      console.error("map unavailable; everything above it still works", err);
      mapLoading = null; // allow a later trigger to retry
      return null;
    });
  return mapLoading;
}

/** Start loading the map shortly before #map scrolls into view. */
function loadMapWhenNear(container: HTMLElement): void {
  if (!("IntersectionObserver" in window)) {
    void ensureMap();
    return;
  }
  const observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        observer.disconnect();
        void ensureMap();
      }
    },
    { rootMargin: "200px" },
  );
  observer.observe(container);
}

function renderProvenance(): void {
  const el = $("provenance");
  el.replaceChildren();
  const table = document.createElement("table");
  const head = document.createElement("tr");
  for (const h of ["Layer", "Source", "Publication date", "Status"]) {
    const th = document.createElement("th");
    th.textContent = h;
    head.append(th);
  }
  table.append(head);
  const rowsDef: [string, string][] = [
    ["light_pollution", "light_pollution"],
    ["land_ownership", "padus"],
    ["darksky_places", "darksky_places"],
  ];
  for (const [layerId, manifestKey] of rowsDef) {
    const manifest = appData?.manifests[manifestKey];
    const tr = document.createElement("tr");
    const tdName = document.createElement("td");
    tdName.textContent = layerId.replace("_", " ");
    const tdSource = document.createElement("td");
    if (manifest) {
      const a = document.createElement("a");
      a.href = manifest.source_url;
      a.textContent = manifest.source_name;
      tdSource.append(a);
    } else {
      tdSource.textContent = "manifest missing";
    }
    const tdPub = document.createElement("td");
    tdPub.textContent = manifest?.publication_date ?? "—";
    const tdFresh = document.createElement("td");
    // Thresholds come from config.json; with no config we cannot judge age, and
    // saying so beats inventing a threshold the maintainer never chose.
    const cfg = appData?.config?.freshness_days[layerId] ?? null;
    const fresh: Freshness = cfg
      ? freshnessOf(manifest?.publication_date ?? null, { ...cfg, layer_id: layerId })
      : "unavailable";
    tdFresh.textContent = `${FRESHNESS_LABEL[fresh]}${layerId === "darksky_places" ? "; manually curated, not exhaustive" : ""}${isFixture(appData?.dataStatus ?? null, layerId) ? "; SAMPLE FIXTURE — not real coverage" : ""}`;
    tr.append(tdName, tdSource, tdPub, tdFresh);
    table.append(tr);
  }
  el.append(table);

  if (!appData?.config) {
    const warn = document.createElement("p");
    warn.className = "hint";
    warn.textContent =
      "config.json could not be loaded, so sky-brightness classes, land-manager labels, and freshness thresholds are unavailable. Darkness and Galactic Center times are computed in your browser and are unaffected.";
    el.append(warn);
  }
}

/**
 * A deploy without the real-data refresh serves offline fixtures for the map
 * layers. Say so where the user will see it, not only in a collapsed panel.
 */
function renderDataNotice(): void {
  // The build bakes this same text into index.html (vite.config.ts), so in a
  // normal deploy this is a no-op and the notice never shifts the page.
  const el = $("data-notice");
  const text = dataNoticeText(appData?.dataStatus);
  if (text === null) {
    el.hidden = true;
    return;
  }
  if (el.textContent !== text) el.textContent = text;
  el.hidden = false;
}

function applyTheme(theme: string): void {
  document.body.dataset.theme = theme;
  localStorage.setItem("theme", theme);
}

async function boot(): Promise<void> {
  applyTheme(localStorage.getItem("theme") ?? "dark");

  const savedTheme = $("theme-select") as HTMLSelectElement;
  savedTheme.value = document.body.dataset.theme ?? "dark";
  savedTheme.addEventListener("change", () => applyTheme(savedTheme.value));

  try {
    appData = await loadData();
  } catch (err) {
    // The published artifacts are an enhancement. Losing them must never cost
    // the user the answer, which is computed client-side.
    console.error("app data unavailable; continuing in degraded mode", err);
    appData = null;
  }

  applyState(parseUrlState(location.hash));
  renderProvenance();
  renderDataNotice();

  $("coord-apply").addEventListener("click", computeAndRender);
  $("coord-input").addEventListener("change", computeAndRender);
  $("date-input").addEventListener("change", computeAndRender);
  for (const id of LAYER_CHECKBOX_IDS) {
    check(id).addEventListener("change", () => {
      void ensureMap();
      void computeAndRender();
    });
  }

  loadMapWhenNear($("map"));

  window.addEventListener("hashchange", () => {
    applyState(parseUrlState(location.hash));
    void computeAndRender();
  });

  await computeAndRender();
}

void boot();
