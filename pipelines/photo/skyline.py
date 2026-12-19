"""Measure the terrain skyline in a solved photo and turn it into a horizon profile.

The sky region (from confirmed stars) stops a little above the terrain, where
haze and extinction thin the stars out. Below its lower edge, in each column,
the skyline is the first brightness edge that stands clear of the sky's own
noise: a dark ridge against sky glow, or a lit rim against dark sky. Taking
the first edge rather than the strongest keeps snow and rock texture further
down from winning.
"""

from __future__ import annotations

import numpy as np
from astropy import units as u
from astropy.coordinates import AltAz, EarthLocation, SkyCoord
from astropy.time import Time
from astropy.wcs import WCS
from PIL import Image, ImageFilter
from shapely.geometry import LineString, Polygon

WORK_WIDTH = 800
SEARCH_ABOVE = 0.04  # of image height, above the sky region's lower edge
SEARCH_BELOW = 0.25
NOISE_BAND = 0.15  # of image height, sampled above the search band
EDGE_SIGMA = 4.0
SMOOTH_COLUMNS = 9
MIN_SKY_WIDTH = 0.6  # of image width


def detect_skyline(image: Image.Image, region: Polygon) -> list[tuple[float, float]]:
    """Skyline as (x, y) points in full-resolution pixels, one per working column."""
    width, height = image.size
    scale = WORK_WIDTH / width
    w, h = WORK_WIDTH, max(2, round(height * scale))
    # A median filter wipes out stars (a few pixels) but keeps ridgelines
    small = image.convert("L").resize((w, h), Image.Resampling.BILINEAR)
    small = small.filter(ImageFilter.MedianFilter(7)).filter(ImageFilter.GaussianBlur(2))
    grad = np.abs(np.diff(np.asarray(small, dtype=float), axis=0))

    ys = np.full(w, np.nan)
    for col in range(w):
        x_full = (col + 0.5) / scale
        cut = region.intersection(LineString([(x_full, 0), (x_full, height)]))
        if cut.is_empty:
            continue
        sky_bottom = cut.bounds[3] * scale
        lo = int(max(0, sky_bottom - SEARCH_ABOVE * h))
        hi = int(min(h - 1, sky_bottom + SEARCH_BELOW * h))
        if hi <= lo:
            continue
        sky = grad[max(0, int(sky_bottom - NOISE_BAND * h)) : lo, col]
        if sky.size > 5:
            median = float(np.median(sky))
            noise = median + 1.4826 * float(np.median(np.abs(sky - median)))
        else:
            noise = 1.0
        hits = np.nonzero(grad[lo:hi, col] > max(1.0, EDGE_SIGMA * noise))[0]
        if hits.size:
            # The threshold trips on the blurred edge's shoulder; climb to its peak
            row = lo + int(hits[0])
            while row + 1 < hi and grad[row + 1, col] >= grad[row, col]:
                row += 1
            ys[col] = row + 0.5

    smoothed = np.full(w, np.nan)
    for col in range(w):
        window = ys[max(0, col - SMOOTH_COLUMNS) : col + SMOOTH_COLUMNS + 1]
        if np.isfinite(window).any():
            smoothed[col] = np.nanmedian(window)
    return [((c + 0.5) / scale, y / scale) for c, y in enumerate(smoothed) if np.isfinite(y)]


def skyline_problems(
    median_residual_px: float, region: Polygon, width: int, max_fit_error_px: float
) -> list[str]:
    """Reasons a frame can't give a trustworthy skyline; empty when it can.

    A loose plate solution misplaces every skyline point, and a sky region that
    spans only part of the frame (stars seen past a window frame, trees or a
    tent) leaves the edge search tracing whatever bounds that patch.
    """
    problems = []
    if median_residual_px > max_fit_error_px:
        problems.append(
            f"plate solution is loose (median fit error {median_residual_px:.1f} px, "
            f"limit {max_fit_error_px:g})"
        )
    minx, _, maxx, _ = region.bounds
    if maxx - minx < MIN_SKY_WIDTH * width:
        problems.append(
            f"open sky spans only {(maxx - minx) / width:.0%} of the frame width "
            f"(need {MIN_SKY_WIDTH:.0%})"
        )
    return problems


def fraction_below_horizon(
    stars_xy: np.ndarray, wcs: WCS, when: Time, where: EarthLocation
) -> float:
    """Share of stars seen in the photo that would be below the horizon then and there.

    A real capture time and place put essentially all of them above it; a wrong
    time zone or a mistyped coordinate puts many below.
    """
    if not len(stars_xy):
        return 0.0
    ra, dec = wcs.all_pix2world(stars_xy[:, 0], stars_xy[:, 1], 0)
    altaz = SkyCoord(ra * u.deg, dec * u.deg).transform_to(AltAz(obstime=when, location=where))
    return float(np.mean(np.asarray(altaz.alt.deg) < -1.0))


def horizon_profile(
    skyline: list[tuple[float, float]], wcs: WCS, when: Time, where: EarthLocation
) -> list[float | None]:
    """Terrain altitude (deg) for azimuths 0..359 seen in the photo; None elsewhere.

    Altitudes are geometric (no refraction), matching the web app's Galactic
    Center altitude. Several skyline points in one degree of azimuth are
    reduced to their median.
    """
    profile: list[float | None] = [None] * 360
    if not skyline:
        return profile
    pixels: np.ndarray = np.asarray(skyline, dtype=float)
    ra, dec = wcs.all_pix2world(pixels[:, 0], pixels[:, 1], 0)
    altaz = SkyCoord(ra * u.deg, dec * u.deg).transform_to(AltAz(obstime=when, location=where))
    az = np.asarray(altaz.az.deg) % 360
    alt = np.asarray(altaz.alt.deg)
    bins = np.round(az).astype(int) % 360
    for b in np.unique(bins):
        profile[int(b)] = round(float(np.median(alt[bins == b])), 3)
    return profile
