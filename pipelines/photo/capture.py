"""When and where a photo was taken (EXIF via exiftool, or given on the command line)."""

from __future__ import annotations

import datetime as dt
import json
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path

from astropy import units as u
from astropy.coordinates import EarthLocation, get_body
from astropy.time import Time

from pipelines.photo.catalogs import SkyObject

BODIES = ("mercury", "venus", "mars", "jupiter", "saturn", "uranus", "neptune", "moon")


@dataclass(frozen=True)
class Capture:
    when: dt.datetime | None  # timezone-aware
    latitude: float | None
    longitude: float | None
    elevation_m: float = 0.0
    # EXIF capture time when the file has no OffsetTimeOriginal to anchor it
    local_time_only: str | None = None

    @property
    def located(self) -> bool:
        return self.latitude is not None and self.longitude is not None

    def time(self) -> Time:
        assert self.when is not None
        return Time(self.when)

    def location(self) -> EarthLocation:
        assert self.latitude is not None and self.longitude is not None
        return EarthLocation.from_geodetic(
            self.longitude * u.deg, self.latitude * u.deg, self.elevation_m * u.m
        )


def parse_when(text: str) -> dt.datetime:
    """ISO 8601 with a UTC offset; a naive time is ambiguous by hours and is refused."""
    when = dt.datetime.fromisoformat(text)
    if when.tzinfo is None:
        raise ValueError(f"{text!r} has no UTC offset (e.g. 2025-01-25T21:40-07:00)")
    return when


def from_exif(photo: Path) -> Capture:
    """Capture time and GPS from EXIF; fields the file lacks come back as None."""
    if shutil.which("exiftool") is None:
        return Capture(None, None, None)
    proc = subprocess.run(
        ["exiftool", "-json", "-n", "-DateTimeOriginal", "-OffsetTimeOriginal",
         "-GPSLatitude", "-GPSLongitude", "-GPSAltitude", str(photo)],
        capture_output=True, text=True, check=False,
    )  # fmt: skip
    if proc.returncode != 0:
        return Capture(None, None, None)
    tags = json.loads(proc.stdout)[0]
    when = None
    local_only = None
    if "DateTimeOriginal" in tags:
        stamp = str(tags["DateTimeOriginal"]).replace(":", "-", 2).replace(" ", "T")
        if "OffsetTimeOriginal" in tags:
            when = parse_when(stamp + str(tags["OffsetTimeOriginal"]))
        else:
            local_only = stamp
    lat = tags.get("GPSLatitude")
    lon = tags.get("GPSLongitude")
    return Capture(
        when,
        float(lat) if lat is not None else None,
        float(lon) if lon is not None else None,
        float(tags.get("GPSAltitude") or 0.0),
        local_only,
    )


def solar_system(capture: Capture) -> list[SkyObject]:
    """Planets and the Moon at capture time; topocentric when the place is known."""
    if capture.when is None:
        return []
    where = capture.location() if capture.located else None
    objects = []
    for name in BODIES:
        # GCRS axes match ICRS; converting with .icrs would move the origin to the
        # solar-system barycenter and point the Moon away from the Sun.
        coord = get_body(name, capture.time(), location=where)
        objects.append(
            SkyObject(name.title(), "planet", float(coord.ra.deg), float(coord.dec.deg), None)
        )
    return objects
