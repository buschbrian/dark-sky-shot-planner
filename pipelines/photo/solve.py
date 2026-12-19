"""Run astrometry.net's solve-field locally; nothing is uploaded anywhere."""

from __future__ import annotations

import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from astropy.io import fits
from astropy.table import Table
from astropy.wcs import WCS


@dataclass
class Solution:
    wcs: WCS
    width: int
    height: int
    # Pixel positions (0-based) of every source the solver detected: stars, snow, lights
    detected_xy: np.ndarray
    median_residual_px: float


class SolveError(RuntimeError):
    pass


def solve(
    image: Path,
    workdir: Path,
    index_dir: Path,
    fov_low_deg: float = 10,
    fov_high_deg: float = 130,
    cpu_limit_s: int = 120,
) -> Solution:
    """Plate-solve ``image`` with a field width between fov_low_deg and fov_high_deg."""
    if shutil.which("solve-field") is None:
        raise SolveError("solve-field not found; install it with `brew install astrometry-net`")
    if not any(index_dir.glob("index-*.fits")):
        raise SolveError(f"no index files in {index_dir}; run scripts/fetch-astrometry-index.sh")
    workdir.mkdir(parents=True, exist_ok=True)
    config = workdir / "astrometry.cfg"
    config.write_text(f"inparallel\nadd_path {index_dir.resolve()}\nautoindex\n")
    stem = image.stem
    cmd = [
        "solve-field", str(image),
        "--config", str(config),
        "--dir", str(workdir),
        "--overwrite", "--no-plots", "--no-remove-lines",
        "--downsample", "2",
        "--scale-units", "degwidth",
        "--scale-low", str(fov_low_deg), "--scale-high", str(fov_high_deg),
        # Wide-angle lenses distort; a 4th-order SIP polynomial absorbs most of it
        "--tweak-order", "4",
        "--crpix-center",
        "--cpulimit", str(cpu_limit_s),
    ]  # fmt: skip
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0 or not (workdir / f"{stem}.solved").exists():
        tail = "\n".join((proc.stdout + proc.stderr).strip().splitlines()[-10:])
        raise SolveError(f"solve-field could not solve {image.name}:\n{tail}")
    return load_solution(workdir, stem)


def load_solution(workdir: Path, stem: str) -> Solution:
    """Read the WCS, detected sources and fit residuals solve-field wrote for ``stem``."""
    header = fits.getheader(workdir / f"{stem}.wcs")
    corr = Table.read(workdir / f"{stem}.corr")
    sources = Table.read(workdir / f"{stem}.axy")
    residual = np.hypot(corr["field_x"] - corr["index_x"], corr["field_y"] - corr["index_y"])
    return Solution(
        wcs=WCS(header),
        width=int(header["IMAGEW"]),
        height=int(header["IMAGEH"]),
        # solve-field pixel coordinates are 1-based (FITS); everything downstream is 0-based
        detected_xy=np.column_stack([sources["X"] - 1, sources["Y"] - 1]),
        median_residual_px=float(np.median(residual)),
    )
