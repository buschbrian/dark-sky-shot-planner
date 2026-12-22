"""CLI: solve a night photo, label it, and measure the skyline it saw.

    uv run python -m pipelines.photo.cli PHOTO [--time ISO --lat LAT --lon LON]
        [--site-id ID --site-name NAME]

Always writes a labeled copy, ``.labels.json`` and ``.footprint.geojson`` to
--out. With a capture time and place (EXIF, or the flags) it also measures
the skyline as a horizon profile; with --site-id that profile is added to
config/horizon-profiles/ so the planner uses it for that spot.
"""

from __future__ import annotations

from pathlib import Path

import click
from PIL import Image

from pipelines.horizons.profiles import HorizonSite, add_site, write_profile
from pipelines.photo import catalogs
from pipelines.photo.capture import Capture, from_exif, parse_when, solar_system
from pipelines.photo.render import draw, write_outputs
from pipelines.photo.sky import confirmed_stars, place, sky_region
from pipelines.photo.skyline import (
    detect_skyline,
    fraction_below_horizon,
    horizon_profile,
    skyline_problems,
)
from pipelines.photo.solve import SolveError, solve

REPO = Path(__file__).parents[2]
MAX_BELOW_HORIZON = 0.02


@click.command()
@click.argument("photo", type=click.Path(exists=True, dir_okay=False, path_type=Path))
@click.option("--out", "out_dir", type=click.Path(path_type=Path), default=Path("data/photo"))
@click.option(
    "--index-dir",
    type=click.Path(file_okay=False, path_type=Path),
    default=REPO / "data" / "astrometry-index",
    show_default=True,
)
@click.option("--time", "when", help="Capture time with UTC offset; overrides EXIF.")
@click.option("--lat", type=float, help="Capture latitude; overrides EXIF GPS.")
@click.option("--lon", type=float, help="Capture longitude; overrides EXIF GPS.")
@click.option("--max-mag", type=float, default=3.0, show_default=True)
@click.option("--fov-low", type=float, default=10, show_default=True, help="Degrees wide.")
@click.option("--fov-high", type=float, default=130, show_default=True, help="Degrees wide.")
@click.option("--cpu-limit", type=int, default=120, show_default=True, help="Solver seconds.")
@click.option(
    "--max-fit-error",
    type=float,
    default=3.0,
    show_default=True,
    help="Largest median solve residual (px) trusted for a skyline.",
)
@click.option("--site-id", help="Add the measured skyline to config/horizon-profiles/.")
@click.option("--site-name", help="Display name for --site-id.")
@click.option("--match-radius", type=float, default=250, show_default=True, help="Meters.")
@click.option("--replace", is_flag=True, help="Overwrite an existing --site-id.")
def main(
    photo: Path,
    out_dir: Path,
    index_dir: Path,
    when: str | None,
    lat: float | None,
    lon: float | None,
    max_mag: float,
    fov_low: float,
    fov_high: float,
    cpu_limit: int,
    max_fit_error: float,
    site_id: str | None,
    site_name: str | None,
    match_radius: float,
    replace: bool,
) -> None:
    exif = from_exif(photo)
    capture = Capture(
        parse_when(when) if when else exif.when,
        lat if lat is not None else exif.latitude,
        lon if lon is not None else exif.longitude,
        exif.elevation_m,
    )
    if site_id and not (capture.when and capture.located):
        raise click.UsageError("--site-id needs a capture time and place (EXIF or flags)")

    out_dir.mkdir(parents=True, exist_ok=True)
    try:
        solution = solve(
            photo, out_dir / "solve" / photo.stem, index_dir, fov_low, fov_high, cpu_limit
        )
    except SolveError as err:
        raise click.ClickException(str(err)) from err

    star_positions = catalogs.bright_star_positions()
    region = sky_region(solution, star_positions)
    objects = catalogs.named_stars(max_mag) + catalogs.messier_objects() + solar_system(capture)
    placed = place(objects, solution, region)
    image = Image.open(photo)
    problems = skyline_problems(solution.median_residual_px, region, solution.width, max_fit_error)
    skyline = [] if problems else detect_skyline(image, region)

    labeled = out_dir / f"{photo.stem}.labeled.jpg"
    draw(image, placed, skyline).save(labeled, quality=92)
    labels_path, geojson_path = write_outputs(photo, out_dir, solution, region, placed)
    click.echo(
        f"OK: {len(placed)} objects, median fit error {solution.median_residual_px:.2f} px\n"
        f"  {labeled}\n  {labels_path}\n  {geojson_path}"
    )

    if problems:
        message = "skyline not measured: " + "; ".join(problems)
        if site_id:
            raise click.ClickException(message)
        click.echo(f"  {message}")
        return
    if not (capture.when and capture.located):
        if capture.when is None and exif.local_time_only:
            reason = (
                f"EXIF time {exif.local_time_only} has no UTC offset; pass --time "
                f"{exif.local_time_only} plus the offset in force there, e.g. -07:00 (MST) "
                "or -06:00 (MDT)"
            )
        else:
            reason = "no capture time and place (EXIF or --time/--lat/--lon)"
        click.echo(f"  skyline not measured: {reason}")
        return
    below = fraction_below_horizon(
        confirmed_stars(solution, star_positions), solution.wcs, capture.time(), capture.location()
    )
    if below > MAX_BELOW_HORIZON:
        message = (
            f"{below:.0%} of the stars in the photo would be below the horizon at "
            f"{capture.when.isoformat()} from {capture.latitude}, {capture.longitude}; "
            "check the time zone and coordinates"
        )
        if site_id:
            raise click.ClickException(message)
        click.echo(f"  skyline not measured: {message}")
        return
    profile = horizon_profile(skyline, solution.wcs, capture.time(), capture.location())
    measured = [alt for alt in profile if alt is not None]
    if not measured:
        click.echo("  skyline not measured: no terrain edge found below the stars")
        return
    profile_path = out_dir / f"{photo.stem}.horizon.csv"
    write_profile(profile_path, profile)
    click.echo(
        f"  {profile_path}: {len(measured)}° of azimuth, terrain "
        f"{min(measured):.1f}° to {max(measured):.1f}°"
    )
    if site_id:
        assert capture.when and capture.latitude is not None and capture.longitude is not None
        site = HorizonSite(
            id=site_id,
            name=site_name or site_id,
            file=f"{site_id}.csv",
            latitude=round(capture.latitude, 6),
            longitude=round(capture.longitude, 6),
            match_radius_m=match_radius,
            method=f"Skyline traced in plate-solved photo {photo.name}",
            measured_on=capture.when.date(),
        )
        sites_path = REPO / "config" / "horizon-profiles" / "sites.json"
        try:
            add_site(sites_path, site, profile, replace=replace)
        except ValueError as err:
            raise click.ClickException(str(err)) from err
        click.echo(f"  added site {site_id!r} to {sites_path}")


if __name__ == "__main__":
    main()
