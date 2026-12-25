import "../style.css";

import { horizonFn, siteFor, type HorizonIndexJson } from "./astronomy/horizon";
import { gcVisibility, planNight, type NightReport } from "./astronomy/planner";
import {
  MAX_FORECAST_DAYS,
  averageCloudCover,
  fetchCloudForecasts,
  type CloudForecast,
} from "./weather/openmeteo";
import { freshnessOf, FRESHNESS_LABEL, type Freshness } from "./freshness";
import { dataNoticeText } from "./datanotice";
import { nightsFrom, rankPlaces, skyNight, type Place, type SkyNight } from "./finder/rank";
import { geocode, matchPlace, parseCoordinates, type Point } from "./finder/search";
import { loadSaved, sameSpot, storeSaved } from "./finder/saved";
import { fetchLandRecords, landText, type LandRecord } from "./land/padus";
// Type-only: erased at build, so maplibre stays out of the entry chunk.
import type * as MapViewModule from "./map/mapview";
import { coreUp, intersect } from "./night/hours";
import { nightVerdict, skyBlocker, type Verdict } from "./night/verdict";
import { dataUrl } from "./paths";
import { glowLabel, sampleGlow, type SkyGlowGrid } from "./radiance";
import { eveningOf, tonightIso } from "./state/tonight";
import {
  DEFAULT_NIGHTS,
  parseUrlState,
  serializeUrlState,
  updateUrlState,
  type UrlState,
} from "./state/urlstate";
import { spotSkyline } from "./terrain/spot";
import { clock, dateInZone, dateLabel, siteZone } from "./time/zone";
import {
  CALCULATED_SOURCE,
  renderAnswer,
  renderAnswerError,
  setAnswerRow,
  terrainText,
} from "./ui/answer";
import { renderFinder } from "./ui/finder";
import { buildSkyEvents, formattersFor, type SkyEventsResult } from "./events/agenda";
import { renderSkyEvents, renderSkyEventsMessage } from "./ui/skyevents";
import { renderTimeline, renderVerdict } from "./ui/verdict";
import type { AppConfigJson, DataStatusJson, ManifestJson } from "./config";

interface AppData {
  /** null when config.json could not be fetched — the app degrades, it does not die. */
  config: AppConfigJson | null;
  glowGrid: SkyGlowGrid | null;
  places: { name: string; latitude: number; longitude: number }[];
  manifests: Record<string, ManifestJson>;
  /** null when data-status.json is absent (a build that predates it). */
  dataStatus: DataStatusJson | null;
  /** null when horizons/index.json is absent: every spot keeps a flat horizon. */
  horizons: HorizonIndexJson | null;
}

interface PlacesGeoJson {
  features: { geometry: { coordinates: [number, number] }; properties: { name: string } }[];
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
/** Used for "tonight" on the finder, and when config.json is missing. */
const DEFAULT_BBOX = { west: -120, south: 31.3, east: -102, north: 49.1 };
const DEFAULT_GC_MIN_ALTITUDE_DEG = 12;

let appData: AppData | null = null;

/** The spot being answered; null shows the trip finder. */
let point: Point | null = null;
/** The night asked for; null follows "tonight". */
let chosenDate: string | null = null;

/**
 * The map (maplibre-gl + pmtiles, most of the JS) is secondary (AGENTS.md
 * invariant 5), so it is a separate chunk loaded on demand by ensureMap():
 * when #map nears the viewport or a layer is toggled. Null until that chunk
 * has loaded; every map-touching path tolerates null.
 */
type MapModule = typeof MapViewModule;
let mapModule: MapModule | null = null;
let mapLoading: Promise<MapModule | null> | null = null;

/**
 * Sky events depend only on place and date. Layer toggles and hash
 * round-trips re-run render with the same inputs, so the sweep is memoised.
 */
const SKY_EVENTS_CACHE_SIZE = 8;
const skyEventsCache = new Map<string, SkyEventsResult>();
/** Key of the list currently on screen; null when a message is showing. */
let skyEventsShownKey: string | null = null;
/** Bumped on every request so a superseded deferred sweep never paints. */
let skyEventsRequest = 0;
/** Bumped on every render so late weather or land data never lands in a newer view. */
let viewRequest = 0;
const skyNightCache = new Map<string, SkyNight>();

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
  // Every artifact is optional at load time. The astronomy is computed in the
  // browser and must keep working even when the published data layers are
  // missing, stale, or half-deployed.
  const manifestDirs = ["light_pollution", "padus", "darksky_places"] as const;
  const [config, dataStatus, horizons, places, manifestList] = await Promise.all([
    fetchJson<AppConfigJson>(dataUrl("config.json")),
    fetchJson<DataStatusJson>(dataUrl("data-status.json")),
    fetchJson<HorizonIndexJson>(dataUrl("horizons/index.json")),
    fetchJson<PlacesGeoJson>(dataUrl("darksky_places/darksky-places.geojson")),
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
  // A synthetic grid is not a sky-brightness reading, so a fixture build
  // withholds city glow rather than fake it.
  const glowGrid = isFixture(dataStatus, "light_pollution")
    ? null
    : await fetchJson<SkyGlowGrid>(dataUrl("light_pollution/skyglow-grid.json"));
  return {
    config,
    glowGrid,
    places: (places?.features ?? []).map((f) => ({
      name: f.properties.name,
      latitude: f.geometry.coordinates[1],
      longitude: f.geometry.coordinates[0],
    })),
    manifests,
    dataStatus,
    horizons,
  };
}

function isFixture(status: DataStatusJson | null, layerId: string): boolean {
  return status?.layers[layerId] === "fixture";
}

function gcMinAltitude(): number {
  return appData?.config?.gc_min_useful_altitude_deg ?? DEFAULT_GC_MIN_ALTITUDE_DEG;
}

/** The middle of the covered area: it decides "tonight" when no spot is set. */
function regionSite(): { latitude: number; longitude: number; zone: string } {
  const { west, south, east, north } = appData?.config?.aoi.bbox ?? DEFAULT_BBOX;
  const latitude = (south + north) / 2;
  const longitude = (west + east) / 2;
  return { latitude, longitude, zone: siteZone(latitude, longitude) };
}

function currentState(): UrlState {
  return {
    lat: point?.latitude ?? null,
    lon: point?.longitude ?? null,
    date: chosenDate,
    layers: LAYER_CHECKBOX_IDS.flatMap((id, i) => (check(id).checked ? [LAYER_VALUES[i]!] : [])),
    nights: Number($<HTMLSelectElement>("nights-select").value),
    weekends: check("weekends-only").checked,
  };
}

function applyState(state: UrlState): void {
  if (state.lat !== null && state.lon !== null) {
    const next = { latitude: state.lat, longitude: state.lon };
    // A searched town keeps its name through its own hash change.
    const name = point && sameSpot(point, next) ? point.name : null;
    point = { ...next, name };
    input("coord-input").value = `${state.lat}, ${state.lon}`;
  } else {
    point = null;
    input("coord-input").value = "";
  }
  chosenDate = state.date;
  $<HTMLSelectElement>("nights-select").value = String(state.nights ?? DEFAULT_NIGHTS);
  check("weekends-only").checked = state.weekends ?? false;
  for (const [i, id] of LAYER_CHECKBOX_IDS.entries()) {
    check(id).checked = state.layers.includes(LAYER_VALUES[i]!);
  }
}

/** Saved spots first, so a saved name wins over the published one nearby. */
function allPlaces(): Omit<Place, "glow">[] {
  const saved = loadSaved().map((s) => ({ ...s, saved: true }));
  const listed = (appData?.places ?? [])
    .filter((p) => !saved.some((s) => sameSpot(s, p)))
    .map((p) => ({ ...p, saved: false }));
  return [...saved, ...listed];
}

function glowAt(latitude: number, longitude: number): number | null {
  return appData?.glowGrid ? sampleGlow(appData.glowGrid, latitude, longitude) : null;
}

/** Resolve what is typed in the place box, then show its answer. */
async function applySearch(): Promise<void> {
  const text = input("coord-input").value;
  const status = $("location-status");
  if (!text.trim()) {
    if (point) showState({ ...currentState(), lat: null, lon: null });
    else status.textContent = "Type a place, a town or coordinates first.";
    return;
  }
  let found: Point | null = parseCoordinates(text) ?? matchPlace(text, allPlaces());
  if (!found) {
    status.textContent = `Looking for ${text.trim()}…`;
    try {
      found = await geocode(text, appData?.config?.aoi.bbox ?? DEFAULT_BBOX);
    } catch {
      status.textContent = "Place search is unavailable right now. Coordinates still work.";
      return;
    }
    if (input("coord-input").value !== text) return; // typed something else meanwhile
  }
  if (!found) {
    status.textContent = `No place called “${text.trim()}” found in the Mountain West. Try a nearby town, or coordinates.`;
    return;
  }
  const latitude = round5(found.latitude);
  const longitude = round5(found.longitude);
  point = { latitude, longitude, name: found.name };
  showState({ ...currentState(), lat: latitude, lon: longitude });
}

const round5 = (v: number): number => Math.round(v * 1e5) / 1e5;

/** Go to a state as a new history entry, so Back returns to the list. */
function showState(state: UrlState): void {
  const hash = serializeUrlState(state);
  if (hash === (location.hash || "#")) {
    applyState(state);
    void render();
  } else {
    location.hash = hash; // hashchange applies and renders it
  }
}

async function render(): Promise<void> {
  const request = ++viewRequest;
  const state = currentState();
  updateUrlState(state);
  syncMap(state.layers);
  $("finder-panel").hidden = point !== null;
  $("answer-panel").hidden = point === null;
  if (point) await renderSpot(point, request);
  else await renderFinderView(request);
}

// ---------------------------------------------------------------- trip finder

async function renderFinderView(request: number): Promise<void> {
  $("location-status").textContent = "";
  $("date-label").textContent = "Starting";
  const start = chosenDate ?? tonightIso(new Date(), regionSite());
  input("date-input").value = start;
  const state = currentState();
  const nights = nightsFrom(start, state.nights ?? DEFAULT_NIGHTS, state.weekends ?? false);
  const el = $("finder");
  const status = $("finder-status");
  const places = allPlaces().map((p): Place => ({ ...p, glow: glowAt(p.latitude, p.longitude) }));
  if (places.length === 0) {
    el.textContent = "The list of places could not be loaded. Search for a spot above instead.";
    return;
  }
  if (!el.hasChildNodes()) el.textContent = "Comparing places…";

  const daysAhead =
    (Date.parse(nights[nights.length - 1]!) - Date.parse(dateInZone(new Date(), "UTC"))) / 86_400_000;
  // Cloud skill fades quickly, so a month-long comparison is ranked on the sky alone.
  const wantsClouds = state.nights === DEFAULT_NIGHTS && daysAhead + 2 <= MAX_FORECAST_DAYS;
  const forecastsPending: Promise<CloudForecast[] | null> = wantsClouds
    ? fetchCloudForecasts(places).catch(() => null)
    : Promise.resolve(null);

  const skies: SkyNight[][] = [];
  for (const place of places) {
    skies.push(nights.map((date) => cachedSkyNight(place, date)));
    await new Promise((resolve) => setTimeout(resolve, 0)); // keep the page responsive
    if (request !== viewRequest) return;
  }
  const forecasts = await forecastsPending;
  if (request !== viewRequest) return;

  const ranking = rankPlaces(
    places.map((place, i) => ({ place, nights: skies[i]!, forecast: forecasts?.[i] ?? null })),
    appData?.config?.sky_glow.noticeable_index ?? Infinity,
  );
  const config = appData?.config ?? null;
  const fetchedAt = forecasts?.[0]?.fetchedAt;
  renderFinder(el, {
    ranking,
    href: (place, date) =>
      serializeUrlState({ ...state, lat: place.latitude, lon: place.longitude, date }),
    glowLabel: (glow) => (config ? glowLabel(glow, config) : ""),
    forecastNote: ranking.usesClouds
      ? `Clouds: Open-Meteo, fetched ${clock(fetchedAt!, regionSite().zone)}.`
      : wantsClouds
        ? "The cloud forecast is unavailable right now, so clouds are not counted."
        : "Clouds are not counted: this range runs past a useful forecast.",
  });
  status.textContent = `Compared ${places.length} places over ${nights.length} night${nights.length === 1 ? "" : "s"}.`;
}

function cachedSkyNight(place: Place, date: string): SkyNight {
  const key = `${place.latitude},${place.longitude},${date}`;
  let night = skyNightCache.get(key);
  if (!night) {
    night = skyNight(place.latitude, place.longitude, date, gcMinAltitude());
    skyNightCache.set(key, night);
  }
  return night;
}

// ---------------------------------------------------------------- one spot

async function renderSpot(spot: Point, request: number): Promise<void> {
  const { latitude, longitude } = spot;
  const answerEl = $("answer");
  const zone = siteZone(latitude, longitude);
  const date = chosenDate ?? tonightIso(new Date(), { latitude, longitude, zone });
  $("date-label").textContent = "Night of";
  input("date-input").value = date;

  const known = allPlaces().find((p) => sameSpot(p, spot));
  const coordinates = `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`;
  const name = known?.name ?? spot.name;
  $("answer-heading").textContent = name ?? coordinates;
  $("location-status").textContent = `Planning ${coordinates} on ${date}.`;
  $<HTMLAnchorElement>("back-to-list").href = serializeUrlState({
    ...currentState(),
    lat: null,
    lon: null,
  });
  renderSaveControl(spot, name, known?.saved ?? false);

  const horizonSite = siteFor(appData?.horizons ?? null, latitude, longitude);
  const horizon = horizonSite ? horizonFn(horizonSite) : undefined;
  const eveningUtc = eveningOf(date, zone);
  let report: NightReport;
  try {
    report = planNight({ latitude, longitude, eveningUtc, ...(horizon ? { horizon } : {}) });
  } catch (err) {
    $("verdict").hidden = true;
    $("timeline").hidden = true;
    renderAnswerError(answerEl, `Could not compute night plan: ${String(err)}`);
    return;
  }

  let core = report.darkness
    ? coreUp(latitude, longitude, report.darkness, gcMinAltitude(), horizon)
    : [];
  // Without a measured skyline, work one out, but only if there is a core for it to hide.
  const awaitingSkyline =
    !horizonSite && report.gc.risesDuringDarkness && intersect(core, report.moonFreeWindows).length > 0;

  const glow = glowAt(latitude, longitude);
  $("answer-date").textContent = dateLabel(date);
  renderAnswer(answerEl, {
    report,
    lat: latitude,
    lon: longitude,
    zone,
    gcMinAltDeg: gcMinAltitude(),
    glow:
      glow !== null && appData?.config && appData.glowGrid
        ? { label: glowLabel(glow, appData.config), year: appData.glowGrid.source_year }
        : null,
    horizonSite,
    awaitingSkyline,
  });

  const clouds = fillClouds(answerEl, spot, report, zone, request);
  const land = fillLand(answerEl, spot, request);
  const decide = (forecast: CloudForecast | null, records: LandRecord[] | null) =>
    nightVerdict({
      report,
      now: new Date(),
      forecast,
      land: records,
      glow: glow !== null && appData?.config ? glowLimits(glow, appData.config) : null,
    });
  // The sky alone can settle a "no"; anything else waits for clouds and land.
  let verdict: Verdict | null = skyBlocker(report, new Date()) ? decide(null, null) : null;
  let forecast: CloudForecast | null | undefined;
  const draw = (): void => {
    renderVerdict($("verdict"), verdict, core, zone);
    renderTimeline($("timeline"), {
      report,
      latitude,
      longitude,
      eveningUtc,
      date,
      zone,
      core,
      forecast,
      stretch: verdict?.stretch ?? null,
    });
  };
  $("verdict").hidden = false;
  draw();
  void Promise.all([clouds, land]).then(([cloudForecast, records]) => {
    if (request !== viewRequest) return;
    forecast = cloudForecast;
    verdict = decide(cloudForecast, records);
    draw();
  });
  if (awaitingSkyline) {
    void spotSkyline(latitude, longitude).then(
      (skyline) => {
        if (request !== viewRequest) return;
        core = coreUp(latitude, longitude, report.darkness!, gcMinAltitude(), skyline);
        const { terrain } = gcVisibility(latitude, longitude, report.moonFreeWindows, skyline);
        setAnswerRow(answerEl, "terrain", terrainText(terrain!, CALCULATED_SOURCE, zone));
        draw();
      },
      () => {
        if (request !== viewRequest) return;
        setAnswerRow(
          answerEl,
          "terrain",
          "The terrain could not be checked. Core times assume a flat horizon.",
        );
      },
    );
  }

  // The ±30-day sweep is 0.1–0.4 s of ephemeris; it is deferred until the
  // answer above has painted, so the number the user came for never waits.
  await updateSkyEvents($("sky-events"), latitude, longitude, date, zone);
}

async function fillClouds(
  answerEl: HTMLElement,
  spot: Point,
  report: NightReport,
  zone: string,
  request: number,
): Promise<CloudForecast | null> {
  if (!report.moonFreeWindows.length) {
    setAnswerRow(answerEl, "clouds", "Not checked: there are no moon-free dark hours to cover.");
    return fetchCloudForecasts([spot]).then(
      ([forecast]) => forecast ?? null,
      () => null,
    ); // the timeline still shows it
  }
  let text: string;
  let forecast: CloudForecast | null = null;
  try {
    forecast = (await fetchCloudForecasts([spot]))[0]!;
    const pct = averageCloudCover(forecast, report.moonFreeWindows);
    text =
      pct === null
        ? `No forecast for this night. Forecasts reach about ${MAX_FORECAST_DAYS} days ahead.`
        : `${pct}% on average over the moon-free hours (Open-Meteo, fetched ${clock(forecast.fetchedAt, zone)})`;
  } catch {
    text = "The forecast is unavailable right now.";
  }
  if (request === viewRequest) setAnswerRow(answerEl, "clouds", text);
  return forecast;
}

/** The land records, or null when they could not be looked up. */
async function fillLand(
  answerEl: HTMLElement,
  spot: Point,
  request: number,
): Promise<LandRecord[] | null> {
  let records: LandRecord[] | null = null;
  let text = "The land record is unavailable right now. Check who manages this spot before you go.";
  try {
    if (appData?.config) {
      records = await fetchLandRecords(
        spot.latitude,
        spot.longitude,
        appData.config.manager_codes,
      );
      text = landText(records);
    }
  } catch {
    // keep the message above
  }
  if (request === viewRequest) setAnswerRow(answerEl, "land", text);
  return records;
}

function glowLimits(
  index: number,
  { sky_glow }: AppConfigJson,
): { index: number; noticeable: number; city: number } {
  // The brightest class, "City sky", is where the Milky Way is lost.
  const city = Math.max(...sky_glow.breakpoints.map((b) => b.index));
  return { index, noticeable: sky_glow.noticeable_index, city };
}

function renderSaveControl(spot: Point, name: string | null, saved: boolean): void {
  const form = $<HTMLFormElement>("save-form");
  const nameInput = input("save-name");
  const button = $<HTMLButtonElement>("save-button");
  $("save-name-field").hidden = saved;
  nameInput.value = name ?? "";
  button.textContent = saved ? "Remove from saved spots" : "Save spot";
  form.onsubmit = (e) => {
    e.preventDefault();
    const others = loadSaved().filter((s) => !sameSpot(s, spot));
    const label = nameInput.value.trim() || `${spot.latitude}, ${spot.longitude}`;
    const next = saved
      ? others
      : [...others, { name: label, latitude: spot.latitude, longitude: spot.longitude }];
    const stored = storeSaved(next);
    $("save-status").textContent = !stored
      ? "This browser would not store the spot."
      : saved
        ? "Removed."
        : "Saved in this browser. It is now ranked with the other places.";
    if (!stored) return;
    renderPlaceOptions();
    if (!saved) $("answer-heading").textContent = label;
    renderSaveControl(spot, saved ? name : label, !saved);
  };
}

function renderLandKey(): void {
  $("land-key").replaceChildren(
    ...(appData?.config?.manager_taxonomy ?? []).map((c) => {
      const li = document.createElement("li");
      const swatch = document.createElement("span");
      swatch.style.background = c.color;
      li.append(swatch, c.label);
      return li;
    }),
  );
}

/** Suggestions for the place box. */
function renderPlaceOptions(): void {
  $("place-options").replaceChildren(
    ...allPlaces().map((p) => {
      const option = document.createElement("option");
      option.value = p.name;
      return option;
    }),
  );
}

async function updateSkyEvents(
  eventsEl: HTMLElement,
  lat: number,
  lon: number,
  dateIso: string,
  zone: string,
): Promise<void> {
  const key = `${lat},${lon},${dateIso}`;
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
      result = buildSkyEvents({ latitude: lat, longitude: lon }, eveningOf(dateIso, zone), {
        formatters: formattersFor(zone),
      });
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
  renderSkyEvents(eventsEl, result, zone, status);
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

// ---------------------------------------------------------------- map

function syncMap(layers: string[]): void {
  if (!mapModule) return; // applied on the map's load event instead
  for (const id of LAYER_VALUES) mapModule.setLayerVisible(id, layers.includes(id));
  mapModule.showSpot(point);
}

/**
 * Load and initialise the map once. Safe to call repeatedly; resolves to null
 * if the map chunk cannot be loaded, which costs the user nothing but the map.
 */
function ensureMap(): Promise<MapModule | null> {
  mapLoading ??= import("./map/mapview")
    .then((mod) => {
      const map = mod.initMap(
        $("map"),
        {
          lp: dataUrl("light_pollution/light-pollution.pmtiles"),
          land: dataUrl("padus/padus.pmtiles"),
          places: dataUrl("darksky_places/darksky-places.geojson"),
        },
        appData?.config?.manager_taxonomy ?? [],
      );
      map.on("click", (e) => {
        const [longitude, latitude] = mod.placeAt(e.point) ?? [e.lngLat.lng, e.lngLat.lat];
        showState({ ...currentState(), lat: round5(latitude), lon: round5(longitude) });
      });
      mapModule = mod;
      // Registered after initMap's own load handler, so the layers exist.
      map.once("load", () => syncMap(currentState().layers));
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

  // Controls work from the first paint: whatever is typed or chosen while the
  // data loads is kept, and acted on once it has arrived.
  applyState(parseUrlState(location.hash));
  const loaded = loadData().then(
    (data) => {
      appData = data;
    },
    (err: unknown) => {
      // The published artifacts are an enhancement. Losing them must never cost
      // the user the answer, which is computed client-side.
      console.error("app data unavailable; continuing in degraded mode", err);
    },
  );
  const whenLoaded = (action: () => unknown) => () => void loaded.then(action);

  $("place-form").addEventListener("submit", (e) => {
    e.preventDefault();
    void loaded.then(applySearch);
  });
  $("date-input").addEventListener("change", () => {
    chosenDate = input("date-input").value || null;
    void loaded.then(render);
  });
  for (const id of ["nights-select", "weekends-only"]) {
    $(id).addEventListener("change", whenLoaded(render));
  }
  for (const id of LAYER_CHECKBOX_IDS) {
    check(id).addEventListener(
      "change",
      whenLoaded(() => {
        void ensureMap();
        const state = currentState();
        updateUrlState(state);
        syncMap(state.layers);
      }),
    );
  }

  window.addEventListener("hashchange", () => {
    // In-page links ("#main", "#provenance-panel") are not app state.
    if (location.hash && !location.hash.includes("=")) return;
    const wasOnList = point === null || !$("finder-panel").hidden;
    applyState(parseUrlState(location.hash));
    void loaded.then(() => {
      void render();
      if (wasOnList === (point === null)) return;
      // A different view: start reading it from its heading.
      window.scrollTo(0, 0);
      $(point ? "answer-heading" : "finder-heading").focus({ preventScroll: true });
    });
  });

  await loaded;
  renderProvenance();
  renderDataNotice();
  renderPlaceOptions();
  renderLandKey();
  await render();
  // After the first render: until the list has filled in, the map sits near
  // the top of the page and would load for everyone.
  loadMapWhenNear($("map"));
}

void boot();
