"""Where the sky is in a solved photo, and where catalog objects land on it."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from astropy import units as u
from astropy.coordinates import SkyCoord
from shapely import concave_hull
from shapely.geometry import MultiPoint, Point, Polygon, box

from pipelines.photo.catalogs import SkyObject
from pipelines.photo.solve import Solution


@dataclass(frozen=True)
class Placed:
    obj: SkyObject
    x: float
    y: float


def to_pixels(ra: np.ndarray, dec: np.ndarray, solution: Solution) -> tuple[np.ndarray, np.ndarray]:
    """0-based pixel positions; NaN for points outside the frame or behind the camera.

    A tangent-plane projection also maps points behind the camera onto the image
    plane, so anything farther from the field center than the frame's
    half-diagonal is dropped before projecting.
    """
    wcs = solution.wcs
    ra = np.atleast_1d(np.asarray(ra, dtype=float))
    dec = np.atleast_1d(np.asarray(dec, dtype=float))
    center_ra, center_dec = wcs.all_pix2world([[solution.width / 2, solution.height / 2]], 0)[0]
    center = SkyCoord(center_ra, center_dec, unit="deg")
    scale = float(np.mean([s.to_value(u.deg) for s in wcs.proj_plane_pixel_scales()]))
    reach = min(scale * float(np.hypot(solution.width, solution.height)) / 2 * 1.1, 85.0)
    near = SkyCoord(ra, dec, unit="deg").separation(center).deg < reach
    x = np.full(ra.shape, np.nan)
    y = np.full(ra.shape, np.nan)
    if near.any():
        x[near], y[near] = wcs.all_world2pix(ra[near], dec[near], 0, quiet=True)
    inside = (x >= 0) & (x < solution.width) & (y >= 0) & (y < solution.height)
    x[~inside] = np.nan
    y[~inside] = np.nan
    return x, y


def confirmed_stars(
    solution: Solution, catalog: tuple[np.ndarray, np.ndarray], tolerance_px: float = 3.0
) -> np.ndarray:
    """Detected sources that sit on a catalog star; snow, rock and lights rarely do."""
    x, y = to_pixels(catalog[0], catalog[1], solution)
    keep = np.isfinite(x)
    catalog_xy = np.column_stack([x[keep], y[keep]])
    detected = solution.detected_xy
    if not len(catalog_xy) or not len(detected):
        return np.empty((0, 2))
    gaps = detected[:, None, :] - catalog_xy[None, :, :]
    distance = np.hypot(gaps[..., 0], gaps[..., 1])
    matched: np.ndarray = detected[distance.min(axis=1) <= tolerance_px]
    return matched


def sky_region(solution: Solution, catalog: tuple[np.ndarray, np.ndarray]) -> Polygon:
    """Pixel polygon around the confirmed stars: the open-sky part of the frame.

    Isolated confirmations (chance alignments on the ground) are dropped first:
    a real star field has neighbours in every direction.
    """
    frame = box(0, 0, solution.width, solution.height)
    points = confirmed_stars(solution, catalog)
    if len(points) < 10:
        return frame
    gaps = points[:, None, :] - points[None, :, :]
    third_nearest = np.sort(np.hypot(gaps[..., 0], gaps[..., 1]), axis=1)[:, 3]
    points = points[third_nearest <= 2.5 * np.median(third_nearest)]
    hull = concave_hull(MultiPoint([tuple(p) for p in points]), ratio=0.3)
    region = hull.buffer(0.02 * solution.width).intersection(frame)
    return region if isinstance(region, Polygon) else frame


def place(objects: list[SkyObject], solution: Solution, region: Polygon) -> list[Placed]:
    """Pixel positions of the objects that land inside ``region``."""
    if not objects:
        return []
    xs, ys = to_pixels(
        np.array([o.ra for o in objects]), np.array([o.dec for o in objects]), solution
    )
    return [
        Placed(obj, float(x), float(y))
        for obj, x, y in zip(objects, xs, ys, strict=True)
        if np.isfinite(x) and region.contains(Point(x, y))
    ]
