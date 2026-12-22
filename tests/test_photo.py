"""Offline tests for pipelines/photo: no solver, no network, synthetic images and WCS."""

from __future__ import annotations

import datetime as dt
import json
import shutil
import subprocess
from pathlib import Path

import numpy as np
import pytest
from astropy import units as u
from astropy.coordinates import AltAz, EarthLocation, SkyCoord, get_body
from astropy.time import Time
from astropy.wcs import WCS
from PIL import Image
from shapely.geometry import Point, box

from pipelines.horizons.profiles import HorizonSite, add_site, load_profile
from pipelines.photo.capture import Capture, from_exif, parse_when, solar_system
from pipelines.photo.catalogs import messier_objects, named_stars, title
from pipelines.photo.sky import place, sky_region, to_pixels
from pipelines.photo.skyline import (
    detect_skyline,
    fraction_below_horizon,
    horizon_profile,
    skyline_problems,
)
from pipelines.photo.solve import Solution

WIDTH, HEIGHT = 1600, 1000
WHEN = Time("2026-04-12T10:00:00", scale="utc")  # 03:00 MST
WHERE = EarthLocation.from_geodetic(-111.0 * u.deg, 38.0 * u.deg, 1500 * u.m)


def pointing_wcs(az: float = 150.0, alt: float = 20.0, scale: float = 0.03) -> WCS:
    """TAN WCS centred on (az, alt) at WHEN/WHERE, north roughly up, scale deg/px."""
    center = SkyCoord(AltAz(az=az * u.deg, alt=alt * u.deg, obstime=WHEN, location=WHERE)).icrs
    wcs = WCS(naxis=2)
    wcs.wcs.ctype = ["RA---TAN", "DEC--TAN"]
    wcs.wcs.crval = [center.ra.deg, center.dec.deg]
    wcs.wcs.crpix = [WIDTH / 2 + 1, HEIGHT / 2 + 1]
    wcs.wcs.cdelt = [-scale, scale]
    return wcs


def solution(wcs: WCS, detected: np.ndarray) -> Solution:
    return Solution(wcs, WIDTH, HEIGHT, detected, 0.5)


def test_named_stars_and_messier_catalogs() -> None:
    stars = {s.name: s for s in named_stars(1.0)}
    assert {"Sirius", "Betelgeuse", "Vega"} <= set(stars)
    assert all(s.mag is not None and s.mag <= 1.0 for s in stars.values())
    assert stars["Sirius"].ra == pytest.approx(101.29, abs=0.05)
    messier = {m.name: m for m in messier_objects()}
    assert len(messier) == 109 and "M102" not in messier
    assert messier["M42"].detail == "Great Nebula in Orion"
    assert title("CRAB NEBULA") == "Crab Nebula"


def test_parse_when_requires_offset() -> None:
    assert parse_when("2026-04-12T03:00-07:00").utcoffset() == dt.timedelta(hours=-7)
    with pytest.raises(ValueError, match="no UTC offset"):
        parse_when("2026-04-12T03:00")


@pytest.mark.skipif(shutil.which("exiftool") is None, reason="exiftool not installed")
def test_from_exif_keeps_a_time_without_offset_aside(tmp_path: Path) -> None:
    photo = tmp_path / "p.jpg"
    Image.new("L", (8, 8)).save(photo)
    tags = ["-DateTimeOriginal=2026:12:11 21:55:47", "-GPSLatitude=37.5", "-GPSLongitude=112"]
    subprocess.run(
        ["exiftool", "-q", "-overwrite_original", *tags, "-GPSLongitudeRef=W", str(photo)],
        check=True,
    )
    capture = from_exif(photo)
    assert capture.when is None
    assert capture.local_time_only == "2026-12-11T21:55:47"
    assert capture.longitude == pytest.approx(-112)
    subprocess.run(
        ["exiftool", "-q", "-overwrite_original", "-OffsetTimeOriginal=-07:00", str(photo)],
        check=True,
    )
    assert from_exif(photo).when == parse_when("2026-12-11T21:55:47-07:00")


def test_solar_system_is_geocentric_not_barycentric() -> None:
    # Total solar eclipse, 2024-04-08 18:18 UTC from Dallas: Moon covers the Sun.
    when = dt.datetime(2024, 4, 8, 18, 18, tzinfo=dt.UTC)
    capture = Capture(when, 32.78, -96.80)
    bodies = {o.name: SkyCoord(o.ra, o.dec, unit="deg") for o in solar_system(capture)}
    sun = get_body("sun", Time(when), location=capture.location())
    sun_coord = SkyCoord(sun.ra, sun.dec)
    assert bodies["Moon"].separation(sun_coord).deg < 0.3
    assert bodies["Venus"].separation(sun_coord).deg < 48
    assert bodies["Mercury"].separation(sun_coord).deg < 29


def test_to_pixels_drops_points_behind_the_camera() -> None:
    wcs = pointing_wcs()
    sol = solution(wcs, np.empty((0, 2)))
    ra0, dec0 = wcs.wcs.crval
    x, y = to_pixels(np.array([ra0, (ra0 + 180) % 360]), np.array([dec0, -dec0]), sol)
    assert x[0] == pytest.approx(WIDTH / 2) and y[0] == pytest.approx(HEIGHT / 2)
    assert np.isnan(x[1]) and np.isnan(y[1])


def test_horizon_profile_round_trips_known_altitudes() -> None:
    wcs = pointing_wcs()
    truth = {az: 2.0 + 0.1 * (az - 140) for az in range(140, 161)}
    altaz = SkyCoord(
        AltAz(
            az=list(truth) * u.deg,
            alt=list(truth.values()) * u.deg,
            obstime=WHEN,
            location=WHERE,
        )
    ).icrs
    px, py = wcs.all_world2pix(altaz.ra.deg, altaz.dec.deg, 0)
    profile = horizon_profile(list(zip(px, py, strict=True)), wcs, WHEN, WHERE)
    for az, alt in truth.items():
        assert profile[az] == pytest.approx(alt, abs=0.01)
    assert sum(a is not None for a in profile) == len(truth)


def test_fraction_below_horizon_flags_a_wrong_time() -> None:
    wcs = pointing_wcs(alt=25)
    rng = np.random.default_rng(1)
    stars = np.column_stack([rng.uniform(0, WIDTH, 200), rng.uniform(0, HEIGHT * 0.4, 200)])
    assert fraction_below_horizon(stars, wcs, WHEN, WHERE) == 0
    assert fraction_below_horizon(stars, wcs, WHEN + 12 * u.hour, WHERE) > 0.5


def star_field(rng: np.random.Generator, count: int, y_max: float) -> np.ndarray:
    return np.column_stack([rng.uniform(0, WIDTH, count), rng.uniform(0, y_max, count)])


def test_sky_region_ignores_ground_and_chance_alignments() -> None:
    wcs = pointing_wcs()
    rng = np.random.default_rng(2)
    sky = star_field(rng, 200, 600)
    lonely = np.array([[300.0, 900.0], [800.0, 900.0], [1300.0, 900.0]])  # stars "on" rocks
    catalog_xy = np.vstack([sky, lonely])
    ra, dec = wcs.all_pix2world(catalog_xy[:, 0], catalog_xy[:, 1], 0)
    ground_junk = np.column_stack([rng.uniform(0, WIDTH, 300), rng.uniform(700, HEIGHT, 300)])
    detected = np.vstack([catalog_xy + rng.normal(0, 0.5, catalog_xy.shape), ground_junk])
    region = sky_region(solution(wcs, detected), (ra, dec))
    assert region.bounds[3] < 650
    assert not any(region.contains(Point(*p)) for p in lonely)
    assert region.contains(Point(WIDTH / 2, 300))


def test_place_keeps_only_objects_in_the_sky() -> None:
    from pipelines.photo.catalogs import SkyObject

    wcs = pointing_wcs()
    (sky_ra, sky_dec), (ground_ra, ground_dec) = wcs.all_pix2world([[800, 200], [800, 900]], 0)
    objects = [
        SkyObject("up", "star", float(sky_ra), float(sky_dec), 1.0),
        SkyObject("down", "star", float(ground_ra), float(ground_dec), 1.0),
    ]
    placed = place(objects, solution(wcs, np.empty((0, 2))), box(0, 0, WIDTH, 600))
    assert [p.obj.name for p in placed] == ["up"]
    assert placed[0].x == pytest.approx(800) and placed[0].y == pytest.approx(200)


def test_detect_skyline_finds_a_dark_ridge_below_the_stars() -> None:
    rng = np.random.default_rng(3)
    xs = np.arange(WIDTH)
    ridge = 680 + 40 * np.sin(xs / 150)
    rows = np.arange(HEIGHT)[:, None]
    pixels = np.where(rows < ridge[None, :], 40.0, 10.0) + rng.normal(0, 2, (HEIGHT, WIDTH))
    for x, y in star_field(rng, 400, 620).astype(int):
        pixels[y : y + 3, x : x + 3] = 230
    image = Image.fromarray(np.clip(pixels, 0, 255).astype(np.uint8))
    skyline = detect_skyline(image, box(0, 0, WIDTH, 600))
    assert len(skyline) > 700
    errors = [abs(y - ridge[min(int(x), WIDTH - 1)]) for x, y in skyline]
    assert np.median(errors) < 4
    assert max(errors) < 15


def test_skyline_problems_gate_loose_solves_and_narrow_sky() -> None:
    wide = box(0, 0, WIDTH, 600)
    assert skyline_problems(0.7, wide, WIDTH, 3.0) == []
    (loose,) = skyline_problems(10.6, wide, WIDTH, 3.0)
    assert "median fit error 10.6 px" in loose
    (narrow,) = skyline_problems(0.7, box(400, 0, 900, 600), WIDTH, 3.0)
    assert "31% of the frame width" in narrow


def test_add_site_writes_profile_and_refuses_duplicates(tmp_path: Path) -> None:
    sites = tmp_path / "sites.json"
    sites.write_text(json.dumps({"sites": []}))
    site = HorizonSite(
        id="rim",
        name="Rim",
        file="rim.csv",
        latitude=37.6,
        longitude=-112.2,
        match_radius_m=200,
        method="test",
        measured_on=dt.date(2026, 12, 12),
    )
    altitudes: list[float | None] = [None] * 360
    altitudes[100:120] = [3.0] * 20
    add_site(sites, site, altitudes)
    assert load_profile(tmp_path / "rim.csv")[110] == 3.0
    assert [s["id"] for s in json.loads(sites.read_text())["sites"]] == ["rim"]
    with pytest.raises(ValueError, match="already exists"):
        add_site(sites, site, altitudes)
    add_site(sites, site, altitudes, replace=True)
    assert len(json.loads(sites.read_text())["sites"]) == 1
