"""Sky catalogs committed under config/sky-catalogs/ (sources: docs/data-licensing.md)."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
from astropy.table import Table

CATALOG_DIR = Path(__file__).parents[2] / "config" / "sky-catalogs"
# HEASARC's Messier notes mix common names with cataloguing remarks
NOT_A_NAME = ("ID WITH", "POST-MESSIER", "NGC", "?", "DOUBLE STAR", "ASTERISM")


@dataclass(frozen=True)
class SkyObject:
    name: str
    kind: str  # "star", "messier" or "planet"
    ra: float  # degrees, ICRS
    dec: float
    mag: float | None
    detail: str = ""


def named_stars(max_mag: float, path: Path | None = None) -> list[SkyObject]:
    """Stars with IAU-approved proper names (IAU WGSN list), brighter than max_mag."""
    lines = (path or CATALOG_DIR / "iau-csn.txt").read_text(encoding="utf-8").splitlines()
    header = next(line for line in lines if line.startswith("#Name/ASCII"))
    name_width = header.index("Name/Diacritics")
    stars = []
    for line in lines:
        if line.startswith("#") or not line.strip():
            continue
        fields = line.split()
        if fields[-1] == "*":
            fields = fields[:-1]
        try:
            ra, dec, mag = float(fields[-3]), float(fields[-2]), float(fields[-7])
        except ValueError:
            continue
        if mag <= max_mag:
            stars.append(SkyObject(line[:name_width].strip(), "star", ra, dec, mag))
    return stars


def messier_objects(path: Path | None = None) -> list[SkyObject]:
    """Messier objects (NASA HEASARC ``messier`` table: 109, without the disputed M102)."""
    table = Table.read(path or CATALOG_DIR / "messier.ecsv")
    objects = []
    for row in table:
        common = str(row["notes"] or "").split("=")[0].strip()
        if any(flag in common for flag in NOT_A_NAME) or common == "--":
            common = ""
        vmag = row["vmag"]
        mag = None if np.ma.is_masked(vmag) else float(vmag)
        name = str(row["name"]).replace(" ", "")
        objects.append(
            SkyObject(name, "messier", float(row["ra"]), float(row["dec"]), mag, title(common))
        )
    return objects


def bright_star_positions(path: Path | None = None) -> tuple[np.ndarray, np.ndarray]:
    """RA and Dec (degrees) of the Yale Bright Star Catalog, ~9,100 stars to V≈6.5."""
    table = Table.read(path or CATALOG_DIR / "bsc5.ecsv")
    return np.asarray(table["ra"], dtype=float), np.asarray(table["dec"], dtype=float)


def title(text: str) -> str:
    small = {"in", "of", "the", "and"}
    words = text.lower().split()
    return " ".join(w if i and w in small else w.capitalize() for i, w in enumerate(words))
