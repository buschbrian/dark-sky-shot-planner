from __future__ import annotations

from pipelines.light_pollution.rasterize import Grid
from pipelines.light_pollution.skyglow import STEP_DEG, skyglow_grid


def _city_grid(radiance: float = 50.0) -> Grid:
    """A 4 x 4 degree dark area with one lit 0.05 degree block near its middle."""
    n = 80
    values = [[0.0] * n for _ in range(n)]
    values[40][40] = radiance
    return Grid(values=values, west=-114.0, south=36.0, east=-110.0, north=40.0)


def _at(out: dict, lat: float, lon: float) -> float:
    return out["rows"][round((out["north"] - lat) / STEP_DEG)][
        round((lon - out["west"]) / STEP_DEG)
    ]


def test_a_dark_pixel_near_a_city_still_has_glow() -> None:
    out = skyglow_grid(_city_grid())
    city, near, far = _at(out, 38.0, -112.0), _at(out, 38.2, -112.0), _at(out, 39.5, -112.0)
    assert city > near > far > 0


def test_glow_stops_at_the_radius() -> None:
    out = skyglow_grid(_city_grid())
    assert _at(out, 40.0, -114.0) == 0  # about 280 km away


def test_small_city_is_not_missed_between_samples() -> None:
    """One lit pixel used to vanish when the grid kept 1 pixel in 60."""
    n = 960  # 15 arc-second pixels
    values = [[0.0] * n for _ in range(n)]
    for r in range(478, 490):
        for c in range(478, 490):
            values[r][c] = 30.0
    out = skyglow_grid(Grid(values=values, west=-114.0, south=36.0, east=-110.0, north=40.0))
    assert _at(out, 38.0, -112.0) > 1


def test_missing_pixels_are_ignored() -> None:
    grid = _city_grid()
    grid["values"][0][0] = float("nan")
    rows = skyglow_grid(grid)["rows"]
    assert all(v == v for row in rows for v in row)
