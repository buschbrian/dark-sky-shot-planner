"""Measured terrain horizon profiles: validate and bundle them for the client.

Each site in ``config/horizon-profiles/sites.json`` points at a two-column CSV
(``azimuth_deg``, ``horizon_alt_deg``), one row per whole degree. A profile
measured from a photograph covers only the azimuths the frame saw, so a blank
altitude means "not measured" and the client treats that direction as flat.
"""

from __future__ import annotations

import csv
import datetime as dt
import json
from pathlib import Path

from pydantic import BaseModel, Field

AZIMUTHS = 360
# Terrain below the astronomical horizon (a rim seen from above) is real but
# rare; anything outside this band is a unit or column mistake.
MIN_ALT_DEG = -10.0
MAX_ALT_DEG = 60.0


class HorizonSite(BaseModel):
    id: str = Field(pattern=r"^[a-z0-9-]+$")
    name: str
    file: str
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    match_radius_m: float = Field(gt=0, le=2000)
    method: str
    measured_on: dt.date


class SiteList(BaseModel):
    sites: list[HorizonSite]


def load_profile(path: Path) -> list[float | None]:
    """Altitude for azimuths 0..359; None where the profile has no measurement."""
    altitudes: list[float | None] = [None] * AZIMUTHS
    seen: set[int] = set()
    with path.open(newline="") as fh:
        reader = csv.DictReader(fh)
        if reader.fieldnames != ["azimuth_deg", "horizon_alt_deg"]:
            raise ValueError(f"{path.name}: header must be azimuth_deg,horizon_alt_deg")
        for line, row in enumerate(reader, start=2):
            az = int(row["azimuth_deg"])
            if not 0 <= az < AZIMUTHS:
                raise ValueError(f"{path.name}:{line}: azimuth {az} outside 0-359")
            if az in seen:
                raise ValueError(f"{path.name}:{line}: azimuth {az} repeated")
            seen.add(az)
            raw = row["horizon_alt_deg"].strip()
            if not raw:
                continue
            alt = float(raw)
            if not MIN_ALT_DEG <= alt <= MAX_ALT_DEG:
                raise ValueError(
                    f"{path.name}:{line}: altitude {alt} outside {MIN_ALT_DEG}..{MAX_ALT_DEG}"
                )
            altitudes[az] = alt
    if all(a is None for a in altitudes):
        raise ValueError(f"{path.name}: no measured azimuths")
    return altitudes


def build_index(sites_path: Path) -> dict[str, object]:
    """The client's horizons/index.json: every site with its profile inlined."""
    site_list = SiteList.model_validate_json(sites_path.read_text())
    ids = [s.id for s in site_list.sites]
    if len(set(ids)) != len(ids):
        raise ValueError("sites.json: duplicate site id")
    sites = []
    for site in site_list.sites:
        altitudes = load_profile(sites_path.parent / site.file)
        sites.append(
            {
                **site.model_dump(mode="json", exclude={"file"}),
                "measured_azimuths": sum(a is not None for a in altitudes),
                "altitudes_deg": altitudes,
            }
        )
    return {"sites": sites}


def write_profile(path: Path, altitudes: list[float | None]) -> None:
    """Two-column CSV, 360 rows; unmeasured azimuths are left blank."""
    rows = [f"{az},{'' if alt is None else alt}\n" for az, alt in enumerate(altitudes)]
    path.write_text("azimuth_deg,horizon_alt_deg\n" + "".join(rows))


def add_site(
    sites_path: Path, site: HorizonSite, altitudes: list[float | None], replace: bool = False
) -> None:
    """Write ``site``'s profile next to sites.json and list it there."""
    site_list = SiteList.model_validate_json(sites_path.read_text())
    if any(s.id == site.id for s in site_list.sites) and not replace:
        raise ValueError(f"site {site.id!r} already exists; pass replace=True to overwrite it")
    write_profile(sites_path.parent / site.file, altitudes)
    load_profile(sites_path.parent / site.file)  # same validation the publisher applies
    others = [s for s in site_list.sites if s.id != site.id]
    updated = SiteList(sites=[*others, site])
    sites_path.write_text(json.dumps(updated.model_dump(mode="json"), indent=2) + "\n")


def write_index(sites_path: Path, out_dir: Path) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / "index.json"
    out_path.write_text(json.dumps(build_index(sites_path), separators=(",", ":")) + "\n")
    return out_path
