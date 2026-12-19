# Contributing

## Prerequisites

- Python 3.11+ with [uv](https://docs.astral.sh/uv/)
- Node 22+

## Quickstart

```bash
# Python side
uv sync --group dev            # base deps + pytest/ruff/mypy
uv run python -m pytest tests/ # golden + unit tests, fully offline

# Frontend
npm install
scripts/build-data.sh          # data/out — see below
npm run dev                    # http://localhost:5173
npm run lint                   # ESLint
npx vitest run                 # client unit tests
npm run test:e2e               # Playwright + axe
```

For e2e, use a Chromium you already have rather than running
`npx playwright install` locally (standing rule in [AGENTS.md](AGENTS.md));
CI installs its own.

On the G3, select the installed browser before running the suite:

```bash
export PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium
npm run test:e2e
```

The map-runtime tests also accept `PLAYWRIGHT_BASE_URL` for an already-running
production preview. Build with `BASE_PATH=/dark-sky-shot-planner/`, start
`BASE_PATH=/dark-sky-shot-planner/ npm run preview -- --host 127.0.0.1 --port 5201`,
then run:

```bash
PLAYWRIGHT_BASE_URL=http://127.0.0.1:5201/dark-sky-shot-planner/ npm run test:e2e -- --grep 'MapLibre runtime'
```

This checks the emitted worker and PMTiles requests under the Pages path,
plus the text answer when WebGL is unavailable. A visible canvas alone is not
evidence that the worker loaded.

The dev server reads pipeline artifacts from `data/out/`. That directory is
gitignored for local builds (only `data-refresh.yml` commits real artifacts
there), so build it before `npm run dev` or `npm run test:e2e`, or the client
boots into an empty page:

```bash
scripts/build-data.sh
```

That runs the five pipeline commands below — keeping any real
artifact already committed under `data/out/` and using the offline fixtures
for the rest — and writes `data/out/data-status.json` so the UI can label
fixture layers. The individual commands, if you need just one:

```bash
uv run python -m pipelines.shared.cli --out data/out
uv run python -m pipelines.light_pollution.cli build --grid tests/fixtures/radiance-grid.json --publication-date 2024-12-01 --out data/out/light_pollution
uv run python -m pipelines.padus.cli --input tests/fixtures/padus-sample.geojson --publication-date 2024-06-01 --out data/out/padus
uv run python -m pipelines.darksky_places.cli build --csv config/darksky-places.csv --out data/out/darksky_places
uv run python -m pipelines.horizons.cli --sites config/horizon-profiles/sites.json --out data/out/horizons
```

The first command is not optional. `config.json` carries the AOI, freshness
thresholds, radiance breakpoints, and the manager taxonomy, and the client
fetches it during boot — without it the app runs in a degraded mode where
sky-brightness classes, land-manager labels, and freshness are all
unavailable.

## Extending the area of interest

1. Edit `config/app-config.json` → `aoi` (states list and bbox).
2. Re-run the pipelines. Tile coverage, the low-res grid, and the client's
   default map view all derive from that one config value.

No code changes are required; if something breaks when you only changed
config, that is a bug.

## Real (networked) data builds

```bash
uv sync --extra fetch   # heavy geo deps
export BLACKMARBLE_TOKEN=...   # NASA Earthdata token, never committed
uv run python -m pipelines.light_pollution.cli fetch-and-build --year 2024 --out /tmp/stage/lp
uv run python -m pipelines.light_pollution.cli build --grid /tmp/stage/lp/staged-grid.json \
  --publication-date 2024-12-01 --out data/out/light_pollution
```

`fetch-and-build` only stages a grid; the second command turns it into tiles,
as `data-refresh.yml` does. Getting the token:
[`docs/credentials-setup.md`](docs/credentials-setup.md). CI never runs these
paths — it is fixture-based by design.

## Night photos: labels and measured skylines

`pipelines/photo/` plate-solves a night photo on your machine, labels the
named stars, Messier objects and planets in it, and measures the terrain
skyline as a horizon profile. Nothing is uploaded. It is a local tool, not
part of CI or the data refresh.

```bash
brew install astrometry-net exiftool     # solve-field; exiftool reads capture time and GPS
uv sync --extra photo
scripts/fetch-astrometry-index.sh        # ~44 MB into data/astrometry-index/ (gitignored)
uv run python -m pipelines.photo.cli PHOTO
```

Outputs go to `data/photo/` (gitignored): a labeled JPEG, `.labels.json`,
a `.footprint.geojson` of the sky region in RA/Dec, and, when the capture
time and place are known, `.horizon.csv`. EXIF supplies them; otherwise pass
`--time 2026-12-12T21:30-07:00 --lat … --lon …` (the UTC offset is
required). Add `--site-id ID --site-name NAME` to write the profile into
`config/horizon-profiles/` for the app. The CLI refuses when the time or
place contradicts the stars in the frame.

Use the camera original or a full-size export that keeps EXIF: web-sized,
heavily processed Milky Way exports often fail to solve.

## Ground rules

- Every PR must keep `ruff`, `mypy --strict`, `tsc --noEmit`, ESLint,
  `pytest`, `vitest`, and Playwright green.
- No secrets, keys, or tokens anywhere, ever. There is no legitimate reason
  for one to exist in this repo.
- New data sources must pass the licensing guard: check `docs/data-licensing.md`
  before reaching for "the" dataset you know.
- Displayed numbers carry provenance. If you add a number, add its source,
  date, and freshness handling.
