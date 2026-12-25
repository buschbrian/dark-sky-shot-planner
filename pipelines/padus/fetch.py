"""Online fetch of PAD-US for the map layer. Public domain data.

Reads the USGS-hosted PAD-US fee-manager service, already generalized for the
map's zooms, so nothing but the standard library is needed. The client asks
the same service about single points (app/src/land/padus.ts).

Never used in CI: golden tests run from committed fixtures.
"""

from __future__ import annotations

import json
import time
import urllib.parse
import urllib.request
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from pipelines.shared.config import BoundingBox

SERVICE_URL = (
    "https://services.arcgis.com/v01gqwM5QqNysAAi/arcgis/rest/services/"
    "Fee_Managers_PADUS/FeatureServer/0"
)
PAGE_SIZE = 500
# About 300 m: finer detail is invisible at the layer's zooms.
SIMPLIFY_DEG = 0.003
# One survey section is 640 acres; smaller parcels vanish at these zooms. The
# point lookup in the client is not filtered.
MIN_ACRES = 600


def _get(path: str, params: dict[str, str]) -> dict[str, Any]:
    url = f"{SERVICE_URL}{path}?{urllib.parse.urlencode(params)}"
    for attempt in range(4):
        try:
            with urllib.request.urlopen(url, timeout=120) as response:
                data: dict[str, Any] = json.load(response)
            # ArcGIS reports failures as HTTP 200 with an error object.
            if "error" not in data:
                return data
            problem = str(data["error"])
        except OSError as exc:
            problem = str(exc)
        time.sleep(5 * (attempt + 1))
    raise RuntimeError(f"PAD-US service failed: {problem}")


def fetch_padus(bbox: BoundingBox) -> dict[str, Any]:
    """Every fee parcel of at least MIN_ACRES touching the bbox, as GeoJSON."""
    query = {
        "where": f"GIS_Acres >= {MIN_ACRES}",
        "geometry": f"{bbox.west},{bbox.south},{bbox.east},{bbox.north}",
        "geometryType": "esriGeometryEnvelope",
        "inSR": "4326",
        "spatialRel": "esriSpatialRelIntersects",
    }
    expected = int(_get("/query", {**query, "returnCountOnly": "true", "f": "json"})["count"])
    features: list[dict[str, Any]] = []
    while len(features) < expected:
        page = _get(
            "/query",
            {
                **query,
                "outFields": "Mang_Name,Mang_Type",
                "outSR": "4326",
                "maxAllowableOffset": str(SIMPLIFY_DEG),
                "geometryPrecision": "4",
                "orderByFields": "OBJECTID",
                "resultOffset": str(len(features)),
                "resultRecordCount": str(PAGE_SIZE),
                "f": "geojson",
            },
        )["features"]
        if not page:
            break
        features.extend(page)
    if len(features) != expected:
        raise RuntimeError(f"PAD-US returned {len(features)} of {expected} features")
    return {
        "type": "FeatureCollection",
        # Generalizing can shrink a sliver to nothing.
        "features": [f for f in features if f.get("geometry")],
    }
