from __future__ import annotations

import json
from pathlib import Path

import pytest
from click.testing import CliRunner

from pipelines.horizons.cli import publish
from pipelines.horizons.profiles import build_index, load_profile

PROFILES = Path(__file__).parents[1] / "config" / "horizon-profiles"


def write_profile(path: Path, rows: list[tuple[int, str]]) -> Path:
    path.write_text("azimuth_deg,horizon_alt_deg\n" + "".join(f"{az},{alt}\n" for az, alt in rows))
    return path


def test_repo_profiles_publish(tmp_path: Path) -> None:
    args = ["--sites", str(PROFILES / "sites.json"), "--out", str(tmp_path)]
    result = CliRunner().invoke(publish, args)
    assert result.exit_code == 0, result.output
    index = json.loads((tmp_path / "index.json").read_text())
    candlestick = next(s for s in index["sites"] if s["id"] == "candlestick-camp")
    assert candlestick["measured_azimuths"] == 360
    # README: range 1.024 deg at azimuth 326 to 8.700 deg at azimuth 14.
    assert candlestick["altitudes_deg"][326] == pytest.approx(1.024)
    assert candlestick["altitudes_deg"][14] == pytest.approx(8.700)
    assert "file" not in candlestick


def test_blank_altitudes_are_unmeasured(tmp_path: Path) -> None:
    altitudes = load_profile(write_profile(tmp_path / "p.csv", [(10, "3.5"), (11, ""), (12, "4")]))
    assert altitudes[10] == 3.5 and altitudes[11] is None and altitudes[12] == 4.0
    assert sum(a is not None for a in altitudes) == 2


@pytest.mark.parametrize(
    ("rows", "message"),
    [
        ([(360, "1")], "outside 0-359"),
        ([(5, "1"), (5, "2")], "repeated"),
        ([(5, "75")], "altitude 75.0"),
        ([(5, "")], "no measured azimuths"),
    ],
)
def test_bad_profiles_are_rejected(
    tmp_path: Path, rows: list[tuple[int, str]], message: str
) -> None:
    with pytest.raises(ValueError, match=message):
        load_profile(write_profile(tmp_path / "p.csv", rows))


def test_duplicate_site_ids_are_rejected(tmp_path: Path) -> None:
    write_profile(tmp_path / "a.csv", [(0, "1")])
    site = {
        "id": "a",
        "name": "A",
        "file": "a.csv",
        "latitude": 38,
        "longitude": -110,
        "match_radius_m": 100,
        "method": "test",
        "measured_on": "2026-01-01",
    }
    (tmp_path / "sites.json").write_text(json.dumps({"sites": [site, site]}))
    with pytest.raises(ValueError, match="duplicate"):
        build_index(tmp_path / "sites.json")
