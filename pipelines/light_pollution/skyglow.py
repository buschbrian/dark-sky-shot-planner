"""Estimate how much city glow reaches each spot, from the radiance grid.

A satellite pixel says how much light leaves the ground *there*. A dark pixel
20 km from Las Vegas still has a bright sky, so the client must not label a
spot from its own pixel. This sums the light around it instead, weighted by
distance**-2.5 (Walker's law, the usual first-order model of sky glow).

The result is a relative index, not a sky-quality-meter reading: it knows
nothing of terrain, aerosols, or lights outside the area of interest.
Pure Python, deterministic, no dependencies.
"""

from __future__ import annotations

import math
from typing import Any

from pipelines.light_pollution.rasterize import Grid

BLOCK_DEG = 0.05  # radiance is averaged to this before summing
STEP_DEG = 0.1  # spacing of the published lattice
RADIUS_KM = 200.0
CORE_KM = 3.0  # softens the distance law close to a source
FALLOFF = 2.5
MIN_RADIANCE = 0.02  # blocks dimmer than this are treated as unlit
KM_PER_DEG_LAT = 110.9
KM_PER_DEG_LON = 111.32


def _block_means(grid: Grid) -> list[list[float]]:
    values = grid["values"]
    n_rows, n_cols = len(values), len(values[0])
    height = grid["north"] - grid["south"]
    width = grid["east"] - grid["west"]
    out_rows = max(1, round(height / BLOCK_DEG))
    out_cols = max(1, round(width / BLOCK_DEG))
    if n_rows < out_rows or n_cols < out_cols:
        # Coarser than a block already (the test fixture): sample it.
        return [
            [
                values[int((r + 0.5) * n_rows / out_rows)][int((c + 0.5) * n_cols / out_cols)]
                for c in range(out_cols)
            ]
            for r in range(out_rows)
        ]
    sums = [[0.0] * out_cols for _ in range(out_rows)]
    counts = [[0] * out_cols for _ in range(out_rows)]
    col_of = [c * out_cols // n_cols for c in range(n_cols)]
    for r, row in enumerate(values):
        sum_row, count_row = sums[r * out_rows // n_rows], counts[r * out_rows // n_rows]
        for c, value in enumerate(row):
            if value == value:  # skip NaN
                sum_row[col_of[c]] += value
                count_row[col_of[c]] += 1
    return [
        [s / n if n else 0.0 for s, n in zip(srow, crow, strict=True)]
        for srow, crow in zip(sums, counts, strict=True)
    ]


def skyglow_grid(grid: Grid) -> dict[str, Any]:
    """Glow index on a regular lattice whose corners are the grid's corners."""
    west, south, east, north = grid["west"], grid["south"], grid["east"], grid["north"]
    blocks = _block_means(grid)
    d_lat = (north - south) / len(blocks)
    d_lon = (east - west) / len(blocks[0])

    sources: list[tuple[float, list[tuple[float, float]]]] = []
    for r, row in enumerate(blocks):
        lat = north - (r + 0.5) * d_lat
        area = d_lat * KM_PER_DEG_LAT * d_lon * KM_PER_DEG_LON * math.cos(math.radians(lat))
        lit = [
            (west + (c + 0.5) * d_lon, value * area)
            for c, value in enumerate(row)
            if value > MIN_RADIANCE
        ]
        if lit:
            sources.append((lat, lit))

    n_rows = max(2, round((north - south) / STEP_DEG) + 1)
    n_cols = max(2, round((east - west) / STEP_DEG) + 1)
    rows: list[list[float]] = []
    for r in range(n_rows):
        lat = north - r * (north - south) / (n_rows - 1)
        km_per_lon = KM_PER_DEG_LON * math.cos(math.radians(lat))
        near = [
            (((s_lat - lat) * KM_PER_DEG_LAT) ** 2, lit)
            for s_lat, lit in sources
            if abs(s_lat - lat) * KM_PER_DEG_LAT <= RADIUS_KM
        ]
        out: list[float] = []
        for c in range(n_cols):
            lon = west + c * (east - west) / (n_cols - 1)
            total = 0.0
            for dy2, lit in near:
                for s_lon, power in lit:
                    d2 = dy2 + ((s_lon - lon) * km_per_lon) ** 2
                    if d2 <= RADIUS_KM**2:
                        total += power * (d2 + CORE_KM**2) ** (-FALLOFF / 2)
            out.append(round(total, 3))
        rows.append(out)
    return {
        "step_deg": STEP_DEG,
        "west": west,
        "south": south,
        "east": east,
        "north": north,
        "rows": rows,
    }
