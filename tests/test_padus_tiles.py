from __future__ import annotations

from typing import Any

import pytest

from pipelines.padus.cli import build_vector_tiles
from pipelines.shared.mvt import lonlat_to_tile_xy


def _square(west: float, south: float, size: float) -> list[list[list[float]]]:
    e, n = west + size, south + size
    return [[[west, south], [e, south], [e, n], [west, n], [west, south]]]


def _collection(geometry: dict[str, Any], manager: str = "BLM") -> dict[str, Any]:
    return {
        "type": "FeatureCollection",
        "features": [
            {"type": "Feature", "properties": {"Mang_Name": manager}, "geometry": geometry}
        ],
    }


def _decode(tiles: dict[tuple[int, int, int], bytes], key: tuple[int, int, int]) -> list[Any]:
    from vt2geojson.tools import vt_bytes_to_geojson

    z, x, y = key
    return vt_bytes_to_geojson(tiles[key], x, y, z)["features"]


def test_every_part_of_a_multipolygon_is_tiled(app_config) -> None:
    parts = [_square(-112.5, 39.0, 0.3), _square(-106.0, 35.0, 0.3)]
    tiles = build_vector_tiles(
        _collection({"type": "MultiPolygon", "coordinates": parts}), app_config
    )
    for lon, lat in ((-112.35, 39.15), (-105.85, 35.15)):
        features = _decode(tiles, (8, *lonlat_to_tile_xy(lon, lat, 8)))
        assert features[0]["properties"] == {"manager": "federal_blm"}


def test_large_parcel_is_clipped_to_each_tile(app_config) -> None:
    tiles = build_vector_tiles(
        _collection({"type": "Polygon", "coordinates": _square(-114.0, 36.0, 6.0)}), app_config
    )
    key = (8, *lonlat_to_tile_xy(-111.0, 39.0, 8))
    ring = _decode(tiles, key)[0]["geometry"]["coordinates"][0]
    lons = [pt[0] for pt in ring]
    assert max(lons) - min(lons) < 2 * 360 / 2**8


def test_a_hole_survives_tiling(app_config) -> None:
    outer, hole = _square(-112.0, 39.0, 1.0)[0], _square(-111.7, 39.3, 0.4)[0]
    tiles = build_vector_tiles(
        _collection({"type": "Polygon", "coordinates": [outer, hole]}), app_config
    )
    z5 = _decode(tiles, (5, *lonlat_to_tile_xy(-111.5, 39.5, 5)))
    assert len(z5[0]["geometry"]["coordinates"]) == 2


@pytest.mark.parametrize("kind", ["Point", "LineString"])
def test_other_geometry_is_skipped(app_config, kind: str) -> None:
    assert (
        build_vector_tiles(_collection({"type": kind, "coordinates": [-111.0, 39.0]}), app_config)
        == {}
    )
