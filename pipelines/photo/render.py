"""Labeled photo, labels JSON and sky-footprint GeoJSON for a solved photo."""

from __future__ import annotations

import json
from dataclasses import asdict
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from shapely.geometry import Polygon, box

from pipelines.photo.catalogs import SkyObject
from pipelines.photo.sky import Placed
from pipelines.photo.solve import Solution

FONT_PATHS = ("/System/Library/Fonts/Avenir Next.ttc", "/System/Library/Fonts/Helvetica.ttc")
COLORS = {"star": (236, 240, 255), "messier": (255, 214, 150), "planet": (150, 225, 255)}
SKYLINE_COLOR = (90, 230, 230)

Box = tuple[float, float, float, float]


def _font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for path in FONT_PATHS:
        if Path(path).exists():
            return ImageFont.truetype(path, size, index=0)
    return ImageFont.load_default(size)


def _label(obj: SkyObject) -> str:
    return f"{obj.name} {obj.detail}" if obj.kind == "messier" and obj.detail else obj.name


def _disjoint(a: Box, b: Box) -> bool:
    return a[2] < b[0] or b[2] < a[0] or a[3] < b[1] or b[3] < a[1]


def draw(
    image: Image.Image,
    placed: list[Placed],
    skyline: list[tuple[float, float]] | None = None,
) -> Image.Image:
    """A copy of the photo with a ring and a name per object, and the skyline if given."""
    width = image.width
    overlay = Image.new("RGBA", image.size, (0, 0, 0, 0))
    pen = ImageDraw.Draw(overlay)
    font = _font(max(12, width // 110))
    ring = max(6, width // 180)
    line = max(1, width // 1200)
    if skyline:
        pen.line(skyline, fill=(*SKYLINE_COLOR, 200), width=line * 2)
    taken: list[Box] = []
    # Brightest first, so they win label space
    for item in sorted(placed, key=lambda p: (p.obj.mag is None, p.obj.mag or 0.0)):
        color = COLORS[item.obj.kind]
        r = ring * (1.8 if item.obj.kind == "messier" else 1)
        pen.ellipse(
            [item.x - r, item.y - r, item.x + r, item.y + r], outline=(*color, 210), width=line
        )
        text = _label(item.obj)
        left, top, right, bottom = pen.textbbox((0, 0), text, font=font)
        tw, th = right - left, bottom - top
        gap = r + ring * 0.6
        offsets = ((gap, -th / 2), (-gap - tw, -th / 2), (-tw / 2, -gap - th), (-tw / 2, gap))
        for dx, dy in offsets:
            bbox = (item.x + dx, item.y + dy, item.x + dx + tw, item.y + dy + th)
            if all(_disjoint(bbox, other) for other in taken):
                taken.append(bbox)
                pen.text((bbox[0] + 1, bbox[1] + 1), text, font=font, fill=(0, 0, 0, 160))
                pen.text(bbox[:2], text, font=font, fill=(*color, 235))
                break
    return Image.alpha_composite(image.convert("RGBA"), overlay).convert("RGB")


def _lonlat(ra: float, dec: float) -> list[float]:
    """Celestial position as GeoJSON lon/lat: RA wrapped to [-180, 180], Dec as latitude."""
    return [round(ra - 360 if ra > 180 else ra, 6), round(dec, 6)]


def _sky_polygon(pixels: Polygon, solution: Solution, samples: int = 200) -> dict[str, Any]:
    ring = pixels.exterior
    points = [ring.interpolate(i / samples, normalized=True) for i in range(samples + 1)]
    world = solution.wcs.all_pix2world(np.array([[p.x, p.y] for p in points]), 0)
    return {"type": "Polygon", "coordinates": [[_lonlat(ra, dec) for ra, dec in world]]}


def write_outputs(
    photo: Path,
    out_dir: Path,
    solution: Solution,
    region: Polygon,
    placed: list[Placed],
) -> tuple[Path, Path]:
    """``<stem>.labels.json`` and ``<stem>.footprint.geojson`` (celestial coordinates)."""
    labels_path = out_dir / f"{photo.stem}.labels.json"
    labels = {
        "photo": photo.name,
        "width": solution.width,
        "height": solution.height,
        "median_fit_error_px": round(solution.median_residual_px, 2),
        "objects": [{**asdict(p.obj), "x": round(p.x, 1), "y": round(p.y, 1)} for p in placed],
    }
    labels_path.write_text(json.dumps(labels, indent=2, ensure_ascii=False) + "\n")

    frame = box(0, 0, solution.width - 1, solution.height - 1)
    features: list[dict[str, Any]] = [
        {
            "type": "Feature",
            "properties": {"layer": "frame", "photo": photo.name},
            "geometry": _sky_polygon(frame, solution),
        },
        {
            "type": "Feature",
            "properties": {"layer": "sky_region", "photo": photo.name},
            "geometry": _sky_polygon(region, solution),
        },
    ]
    for p in placed:
        features.append(
            {
                "type": "Feature",
                "properties": {
                    "layer": "object",
                    "name": p.obj.name,
                    "kind": p.obj.kind,
                    "mag": p.obj.mag,
                    "detail": p.obj.detail,
                },
                "geometry": {"type": "Point", "coordinates": _lonlat(p.obj.ra, p.obj.dec)},
            }
        )
    geojson_path = out_dir / f"{photo.stem}.footprint.geojson"
    geojson = {
        "type": "FeatureCollection",
        "description": (
            "Celestial coordinates (ICRS): longitude = right ascension wrapped to "
            "[-180, 180], latitude = declination. Not Earth coordinates."
        ),
        "features": features,
    }
    geojson_path.write_text(json.dumps(geojson, ensure_ascii=False) + "\n")
    return labels_path, geojson_path
