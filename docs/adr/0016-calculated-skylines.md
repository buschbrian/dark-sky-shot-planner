# ADR-0016: Calculated skylines for any spot

**Status:** accepted · **Date:** 2026-12-25 · Amends ADR-0013

## Decision

Where no measured profile covers the spot, the browser works out the skyline
between azimuths 120° and 240°, the arc the Galactic Center crosses, from
[AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/). It is a port
of the iOS app's ray march: along each whole degree, the largest elevation
angle to any ground out to 80 km, from 1.7 m above the ground, with earth
curvature and refraction (k = 0.13).

- **Tiles:** zoom 14 to 1 km, 12 to 6 km, 10 to 80 km; about 20 tiles, 1.6 MB.
- **Only when it matters:** nothing is fetched unless the core is up in
  moonless darkness on the chosen night.
- **Measured profiles still win** where there is one.
- **All or nothing:** a missing tile fails the skyline and the answer says core
  times assume a flat horizon.
- PNGs are decoded in our own code, not a canvas. Browsers that resist
  fingerprinting add noise to canvas pixels, and one step of red is 256 m.

## Why

ADR-0013 set this aside as heavy for every click. Limiting the arc, the zoom
levels and the nights removes most of that weight, and a flat horizon is wrong
in the direction that costs a shoot.

## Evidence (2026-12-25)

Against the ArcGIS Skyline profile for Candlestick Camp, 120–240°: 0.33° RMS.
Out to 16 km, the core's rise and set times from April to August are within 5
minutes of those from the measured profile (`app/tests/skyline.test.ts`).

Against a finer reference (zoom 15 near the spot) at eight sites, the error was
under 0.3° RMS except Arches, 0.85° RMS and 2.2° at worst, where rock fins stand
close by. Without zoom 14 near the spot, Arches was off by up to 8.6°.

## Alternatives considered

- **USGS 3DEP services directly**: one source, but a request per ray or a
  large raster export for each spot.
- **Precomputing skylines for the listed places**: does nothing for saved
  spots or map clicks, which are where terrain surprises people.
- **A web worker**: the work is a fraction of a second. Revisit if it is felt
  on a phone.

## Consequences

- Trees, buildings and boulders are not in the data, and walls close by can be
  off by a degree or two. The answer says so.
- The moon is still timed against a flat horizon.
- The trip finder still ranks on a flat horizon.
- The tile host learns roughly which area is being checked, as the weather and
  land services already do.
