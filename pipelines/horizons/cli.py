"""CLI: publish measured terrain horizon profiles for the client.

Fully offline: every input is a file in config/horizon-profiles/.
"""

from __future__ import annotations

from pathlib import Path

import click

from pipelines.horizons.profiles import write_index


@click.command()
@click.option(
    "--sites",
    "sites_path",
    type=click.Path(exists=True, dir_okay=False, path_type=Path),
    default=Path("config/horizon-profiles/sites.json"),
    show_default=True,
)
@click.option("--out", "out_dir", type=click.Path(path_type=Path), required=True)
def publish(sites_path: Path, out_dir: Path) -> None:
    """Validate every profile listed in sites.json and write ``<out>/index.json``."""
    try:
        out_path = write_index(sites_path, out_dir)
    except ValueError as err:
        click.echo(f"ERROR: {err}", err=True)
        raise SystemExit(1) from err
    click.echo(f"OK: horizon profiles -> {out_path}")


if __name__ == "__main__":
    publish()
