import { Protocol } from "pmtiles";
import {
  Map as MapLibreMap,
  Marker,
  addProtocol,
  setWorkerUrl,
  type ExpressionSpecification,
  type PointLike,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";

import type { ManagerClassJson } from "../config";

/**
 * The map is an enhancement, never the interface. It initializes lazily and
 * never takes programmatic focus; every state in the app is completable
 * without touching it.
 */

let initialized = false;
let map: MapLibreMap | null = null;

export function initMap(
  container: HTMLElement,
  dataUrls: { lp?: string; land?: string; places?: string },
  managers: readonly ManagerClassJson[],
): MapLibreMap {
  if (initialized && map) return map;
  const protocol = new Protocol();
  addProtocol("pmtiles", protocol.tile);
  setWorkerUrl(workerUrl);

  map = new MapLibreMap({
    container,
    style: {
      version: 8,
      sources: {},
      layers: [
        {
          id: "bg",
          type: "background",
          paint: { "background-color": "#0b0e14" },
        },
      ],
    },
    center: [-111.5, 39.5],
    zoom: 5,
    attributionControl: false,
    interactive: true,
    keyboard: false,
  });

  map.on("load", () => {
    if (!map) return;
    if (dataUrls.lp) addLightPollution(map, dataUrls.lp);
    if (dataUrls.land) addLandOwnership(map, dataUrls.land, managers);
    if (dataUrls.places) addPlaces(map, dataUrls.places);
  });

  initialized = true;
  return map;
}

export function getMap(): MapLibreMap | null {
  return map;
}

function addLightPollution(m: MapLibreMap, url: string): void {
  m.addSource("lp", { type: "raster", url: `pmtiles://${url}` });
  m.addLayer({
    id: "lp-layer",
    type: "raster",
    source: "lp",
    paint: { "raster-opacity": 0.9 },
  });
}

function addLandOwnership(
  m: MapLibreMap,
  url: string,
  managers: readonly ManagerClassJson[],
): void {
  // Tiles carry the taxonomy key; its color lives in config.
  const color = (
    managers.length
      ? ["match", ["get", "manager"], ...managers.flatMap((c) => [c.key, c.color]), "#555555"]
      : ["literal", "#555555"]
  ) as ExpressionSpecification;
  m.addSource("land", { type: "vector", url: `pmtiles://${url}` });
  m.addLayer(
    {
      id: "land-fill",
      type: "fill",
      source: "land",
      "source-layer": "padus",
      paint: { "fill-color": color, "fill-opacity": 0.25 },
    },
    undefined,
  );
  m.addLayer(
    {
      id: "land-line",
      type: "line",
      source: "land",
      "source-layer": "padus",
      paint: { "line-color": color, "line-width": 0.5 },
    },
    undefined,
  );
}

function addPlaces(m: MapLibreMap, url: string): void {
  m.addSource("places", { type: "geojson", data: url });
  m.addLayer({
    id: "places-circle",
    type: "circle",
    source: "places",
    paint: {
      "circle-radius": 6,
      "circle-color": "#ffd54d",
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 1,
    },
  });
}

/** Coordinates of the dark-sky place drawn under a click, if any. */
export function placeAt(at: { x: number; y: number }): [number, number] | null {
  if (!map?.getLayer("places-circle")) return null;
  const box: [PointLike, PointLike] = [
    [at.x - 8, at.y - 8],
    [at.x + 8, at.y + 8],
  ];
  const [hit] = map.queryRenderedFeatures(box, { layers: ["places-circle"] });
  return hit?.geometry.type === "Point" ? (hit.geometry.coordinates as [number, number]) : null;
}

let marker: Marker | null = null;

/** Mark and centre the spot being answered; null clears it. */
export function showSpot(spot: { latitude: number; longitude: number } | null): void {
  if (!map) return;
  if (!spot) {
    marker?.remove();
    marker = null;
    return;
  }
  const at: [number, number] = [spot.longitude, spot.latitude];
  const last = marker?.getLngLat();
  if (last && last.lng === at[0] && last.lat === at[1]) return;
  marker ??= new Marker({ color: "#ff5d73" });
  marker.setLngLat(at).addTo(map);
  map.jumpTo({ center: at, zoom: Math.max(map.getZoom(), 7) });
}

export function setLayerVisible(layerId: string, visible: boolean): void {
  if (!map) return;
  const ids: Record<string, string[]> = {
    lp: ["lp-layer"],
    land: ["land-fill", "land-line"],
    places: ["places-circle"],
  };
  for (const id of ids[layerId] ?? []) {
    if (map.getLayer(id)) {
      map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
    }
  }
}
