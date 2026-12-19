# ADR-0013: Measured terrain horizons, including skylines from night photos

**Status:** accepted · **Date:** 2026-12-19

## Decision

The web app times the Galactic Center against a measured terrain horizon
when the clicked point is within `match_radius_m` of a site in
`config/horizon-profiles/sites.json`; everywhere else it keeps the flat 0°
horizon. `pipelines/horizons/` validates the per-site CSVs and publishes them
inline in `data/out/horizons/index.json`, which the client loads at boot. A
profile may leave azimuths blank; the client treats them as flat and the
answer says how many degrees were measured.

Profiles come from a DEM skyline analysis or from `pipelines/photo/`, which
plate-solves a night photo locally with astrometry.net and converts the
skyline it sees to altitude and azimuth at the capture time and place. The
photo pipeline is a local tool: it is not run in CI or by the data refresh,
and its solver, index files and outputs never enter `data/out/`.

## Context

Canyon rims and ridgelines routinely hide the core for the first hour after
it "rises"; a flat-horizon answer is wrong there in the direction that costs
a shoot. A DEM skyline needs GIS software and a DEM per site. A night photo
taken from the spot already records the true skyline, including trees and
rock the DEM misses, and the stars in it fix the pointing to arcminutes.

## Alternatives considered

- **Global DEM horizons in the browser** — every click would fetch terrain
  tiles and ray-march 360 azimuths; heavy, and wrong near trees and
  overhangs. Revisit with the iOS app's terrain plans (ADR-0009).
- **Online plate solving (nova.astrometry.net)** — uploads personal photos
  with location; needs an API key. Local `solve-field` needs neither.
- **Interpolating unmeasured azimuths from neighbours** — invents terrain
  the photo never saw. Flat-and-disclosed is honest.

## Consequences

Only listed sites get terrain-aware timing. Each site carries its method and
date, shown in the answer. A wrong capture time or place would produce a
plausible-looking but wrong profile, so the photo CLI refuses to write one
when the frame's stars would be below the horizon at that time and place.
