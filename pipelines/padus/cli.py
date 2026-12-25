"""CLI: build the land-ownership vector layer from PAD-US.

- ``--input``: offline. Reads staged GeoJSON, normalizes the manager taxonomy,
  emits vector PMTiles + taxonomy file + manifest. Golden tests use this path.
- ``--fetch``: online. Reads the USGS PAD-US service first. Never used by CI.
"""

from __future__ import annotations

import datetime as dt
import json
from pathlib import Path
from typing import Any

import click
from pmtiles.tile import TileType

from pipelines.padus.fetch import fetch_padus
from pipelines.padus.taxonomy import normalize_manager, validate_taxonomy_keys
from pipelines.shared.config import AppConfig, load_config
from pipelines.shared.manifest import Artifact, build_manifest, sha256_file
from pipelines.shared.mvt import (
    GeometryType,
    TileBuilder,
    lonlat_to_tile_coords,
    lonlat_to_tile_xy,
)
from pipelines.shared.tiles import Bounds, write_pmtiles

MIN_ZOOM = 5  # the zoom the map opens at
MAX_ZOOM = 8  # the client overzooms past this
EXTENT = 4096
BUFFER = 64
MIN_STEP = 6  # tile units (4096 across) between kept vertices
MIN_AREA = 40  # square tile units; smaller rings are invisible


def _manager_of(props: dict[str, Any]) -> tuple[str, str]:
    """Return (taxonomy_key, raw_manager_label) for one PAD-US feature."""
    raw = str(props.get("Mang_Name") or props.get("raw_manager") or "Unknown")
    key = normalize_manager(
        mang_type=props.get("Mang_Type"),
        mang_name=props.get("Mang_Name"),
        category=props.get("Cat_Describe"),
    )
    return key, raw


Ring = list[tuple[float, float]]
Polygon = list[Ring]


def _polygons(geometry: dict[str, Any]) -> list[Polygon]:
    """Every polygon of a Polygon or MultiPolygon, in Web Mercator [0, 1] units."""
    kind = geometry.get("type")
    if kind == "Polygon":
        parts = [geometry["coordinates"]]
    elif kind == "MultiPolygon":
        parts = geometry["coordinates"]
    else:
        return []
    return [
        [[lonlat_to_tile_coords(pt[0], pt[1], 0, 0, 0, extent=1) for pt in ring] for ring in part]
        for part in parts
    ]


def _clip_axis(ring: Ring, axis: int, limit: float, keep_above: bool) -> Ring:
    """Sutherland-Hodgman against one axis-aligned edge."""
    out: Ring = []
    prev = ring[-1]
    prev_in = (prev[axis] >= limit) == keep_above or prev[axis] == limit
    for cur in ring:
        cur_in = (cur[axis] >= limit) == keep_above or cur[axis] == limit
        if cur_in != prev_in:
            t = (limit - prev[axis]) / (cur[axis] - prev[axis])
            other = prev[1 - axis] + t * (cur[1 - axis] - prev[1 - axis])
            out.append((limit, other) if axis == 0 else (other, limit))
        if cur_in:
            out.append(cur)
        prev, prev_in = cur, cur_in
    return out


def _clip(polygon: Polygon, box: tuple[float, float, float, float]) -> Polygon:
    """Clip to (x0, y0, x1, y1). Empty when the exterior ring falls outside."""
    out: Polygon = []
    for i, ring in enumerate(polygon):
        xs, ys = [p[0] for p in ring], [p[1] for p in ring]
        extent = (min(xs), min(ys), max(xs), max(ys))
        for axis, limit, above, crosses in (
            (0, box[0], True, extent[0] < box[0]),
            (1, box[1], True, extent[1] < box[1]),
            (0, box[2], False, extent[2] > box[2]),
            (1, box[3], False, extent[3] > box[3]),
        ):
            if crosses and ring:
                ring = _clip_axis(ring, axis, limit, above)
        if len(ring) >= 3:
            out.append(ring)
        elif i == 0:
            return []
    return out


def _tile_ring(ring: Ring, z: int, x: int, y: int) -> tuple[tuple[float, float], ...] | None:
    """Integer tile coordinates, dropping points too close together to see."""
    scale = EXTENT * 2**z
    pts: list[tuple[float, float]] = []
    for wx, wy in ring:
        pt = (round(wx * scale - x * EXTENT), round(wy * scale - y * EXTENT))
        if not pts or abs(pt[0] - pts[-1][0]) + abs(pt[1] - pts[-1][1]) >= MIN_STEP:
            pts.append(pt)
    if len(pts) > 1 and pts[0] == pts[-1]:
        pts.pop()
    if len(pts) < 3:
        return None
    area = sum(
        ax * by - bx * ay for (ax, ay), (bx, by) in zip(pts, (*pts[1:], pts[0]), strict=True)
    )
    return tuple(pts) if abs(area) >= 2 * MIN_AREA else None


def build_vector_tiles(
    geojson: dict[str, Any], app_config: AppConfig
) -> dict[tuple[int, int, int], bytes]:
    """Tile every polygon across the configured zooms.

    Each polygon is clipped to a tile (plus a small buffer so outlines do not
    show at tile edges), then to that tile's children, so a parcel covering
    half a state costs each tile only the part inside it.
    """
    unknown = validate_taxonomy_keys(
        app_config, {_manager_of(f["properties"])[0] for f in geojson["features"]}
    )
    if unknown:
        raise SystemExit(f"taxonomy keys missing from config: {unknown}")

    layers: dict[tuple[int, int, int], TileBuilder] = {}
    counts: dict[tuple[int, int, int], int] = {}

    def visit(polygon: Polygon, attributes: dict[str, str], z: int, x: int, y: int) -> None:
        size = 1 / 2**z
        pad = size * BUFFER / EXTENT
        clipped = _clip(
            polygon,
            (x * size - pad, y * size - pad, (x + 1) * size + pad, (y + 1) * size + pad),
        )
        if not clipped:
            return
        if z >= MIN_ZOOM:
            rings = [_tile_ring(ring, z, x, y) for ring in clipped]
            if rings[0] is not None:
                key = (z, x, y)
                fid = counts.get(key, 0)
                layers.setdefault(key, TileBuilder()).layer("padus").add_feature(
                    GeometryType.POLYGON, [r for r in rings if r is not None], attributes, fid
                )
                counts[key] = fid + 1
        if z < MAX_ZOOM:
            for cx in (2 * x, 2 * x + 1):
                for cy in (2 * y, 2 * y + 1):
                    visit(clipped, attributes, z + 1, cx, cy)

    bbox = app_config.aoi.bbox
    x0, y0 = lonlat_to_tile_xy(bbox.west, bbox.north, MIN_ZOOM)
    x1, y1 = lonlat_to_tile_xy(bbox.east, bbox.south, MIN_ZOOM)
    for feature in geojson["features"]:
        attributes = {"manager": _manager_of(feature["properties"])[0]}
        for polygon in _polygons(feature["geometry"]):
            if len(polygon[0]) < 3:
                continue
            xs, ys = [p[0] for p in polygon[0]], [p[1] for p in polygon[0]]
            n = 2**MIN_ZOOM
            for x in range(max(x0, int(min(xs) * n)), min(x1, int(max(xs) * n)) + 1):
                for y in range(max(y0, int(min(ys) * n)), min(y1, int(max(ys) * n)) + 1):
                    visit(polygon, attributes, MIN_ZOOM, x, y)
    return {key: builder.encode() for key, builder in layers.items()}


@click.command()
@click.option("--input", "input_path", type=click.Path(exists=True, path_type=Path))
@click.option("--fetch", is_flag=True, help="Read the USGS PAD-US service instead of --input.")
@click.option("--publication-date", type=click.DateTime(["%Y-%m-%d"]), required=True)
@click.option("--out", "out_dir", type=click.Path(path_type=Path), required=True)
def build(
    input_path: Path | None, fetch: bool, publication_date: dt.datetime, out_dir: Path
) -> None:
    app_config = load_config()
    if fetch == (input_path is not None):
        raise click.UsageError("pass exactly one of --input and --fetch")
    geojson: dict[str, Any] = (
        json.loads(input_path.read_text()) if input_path else fetch_padus(app_config.aoi.bbox)
    )
    tiles = build_vector_tiles(geojson, app_config)
    if not tiles:
        raise SystemExit("no features tiled; check input coverage")

    bbox = Bounds(
        west=app_config.aoi.bbox.west,
        south=app_config.aoi.bbox.south,
        east=app_config.aoi.bbox.east,
        north=app_config.aoi.bbox.north,
    )
    pmtiles_path = out_dir / "padus.pmtiles"
    write_pmtiles(
        tiles,
        pmtiles_path,
        tile_type=TileType.MVT,
        bounds=bbox,
        attribution="PAD-US, USGS. Public domain.",
        extra_metadata={"vector_layers": [{"id": "padus", "fields": {"manager": "String"}}]},
    )

    taxonomy_path = out_dir / "managers.json"
    taxonomy_path.write_text(
        json.dumps([c.model_dump() for c in app_config.manager_taxonomy], indent=2)
    )

    managers = {_manager_of(f["properties"])[0] for f in geojson["features"]}
    manifest = build_manifest(
        layer_id="land_ownership",
        source_name="USGS Protected Areas Database (PAD-US)",
        source_url="https://www.usgs.gov/programs/gap-analysis-project/science/pad-us-data-download",
        license="Public domain (U.S. Government work)",
        license_url="https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits",
        publication_date=publication_date.date(),
        artifacts=[
            Artifact(
                path=pmtiles_path.name,
                sha256=sha256_file(pmtiles_path),
                bytes=pmtiles_path.stat().st_size,
            ),
            Artifact(
                path=taxonomy_path.name,
                sha256=sha256_file(taxonomy_path),
                bytes=taxonomy_path.stat().st_size,
            ),
        ],
        counts={
            "tiles": len(tiles),
            "features": len(geojson["features"]),
            "manager_classes": len(managers),
        },
        now_utc=dt.datetime.now(dt.UTC),
    )
    manifest.write(out_dir)
    click.echo(f"OK: {len(tiles)} tiles -> {pmtiles_path}")


if __name__ == "__main__":
    build()
