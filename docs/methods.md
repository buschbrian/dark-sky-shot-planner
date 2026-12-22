# Methods: how every displayed number is computed

Written for a skeptical reader. No claims beyond what the math supports.

## Moon-free astronomical darkness (the headline number)

1. **Astronomical darkness window.** We find the two instants when the sun's
   *topocentric* altitude crosses −18°: descending in the evening, ascending
   in the morning (`astronomy-engine`, `SearchAltitude` on an observer at the
   location, sea level). Below −18°, sunlight contributes negligibly to sky
   brightness — this is the standard definition of astronomical night.
   If no crossing occurs (high latitude around summer solstice), we say "no
   astronomical darkness on this date at this location" and stop.
2. **Moon-below-horizon windows.** Moonrise and moonset are topocentric
   apparent-rise/set events including refraction (`SearchRiseSet`). We build
   every moon-up interval overlapping the dark window from a state probe 12 h
   before dusk.
3. **Intersection.** Moon-free darkness = dark window minus moon-up time,
   computed as explicit sub-intervals. The headline minutes are the length of
   that intersection; if the moon splits the night, each piece is listed.

Accuracy follows `astronomy-engine` (~1′ for sun/moon positions), which is
minutes-level in window boundaries — well inside photographic relevance.

## Galactic Center visibility

The Galactic Center (Sgr A*) is treated as a fixed star at RA 17h45m40.04s,
Dec −29°00′28.1″. Altitude/azimuth across each moon-free window are sampled
every 5 minutes; the reported peak is the maximum sample (±2–3 arcmin
positionally, ±~3 minutes temporally). **Usability threshold:** peaks below
the configured minimum (default 12°) are labeled not usefully photographable:
at low altitude you look through more atmosphere and extinction dims Sgr A*
severely. The threshold is configurable because it is a judgment, not physics.

If the GC never climbs above the horizon during darkness (roughly November–
February at Mountain West latitudes), the app says so plainly.

## Terrain horizon (measured sites only)

Everywhere else the horizon is flat (0°). Within a site's `match_radius_m` of
a profile in `config/horizon-profiles/`, each 5-minute GC sample is compared
with the terrain at its azimuth, linearly interpolated between whole degrees.
The answer reports when the GC first clears the terrain, or that it is
already clear at the start of darkness, or that it stays behind the terrain;
plus the most it gets above it. Altitudes are geometric (no refraction) on
both sides. Azimuths a profile leaves blank count as flat, and the answer
says how many degrees were actually measured.

Profiles come from a DEM skyline analysis or from a plate-solved night photo
(`pipelines/photo/`). For a photo: astrometry.net solves the frame locally;
detected sources that match a Yale Bright Star Catalog star within 3 px, minus
isolated matches, outline the open sky; below that outline, each column's
skyline is the first brightness edge clearly above the sky's own noise, refined
to the edge's peak. Each skyline pixel goes through the WCS to RA/Dec and then
to altitude/azimuth at the capture time and place. No skyline is measured
when the plate solution's median residual exceeds 3 px, or when the open sky
spans less than 60% of the frame width (stars glimpsed past a window frame or
trees, where the edge search would trace the obstruction). If more than 2% of the
matched stars would be below the horizon at that time and place, the time
zone or coordinates are wrong and no profile is written.

## Moon illumination

`Illumination(Moon)` phase fraction at the midpoint of the moon-free peak
window. Displayed as a percentage; it contextualizes the headline number but
is never itself the answer.

## Sky brightness ("how dark is this spot?")

A downsampled VIIRS VNP46A4 radiance grid (0.25° cells, nearest-neighbor)
published by the light-pollution pipeline is sampled at your point and mapped
to a label via the same breakpoints that color the tiles (ADR-0005).
**This is an annual composite average** — the label shows the source year so
staleness is visible. It cannot see clouds, fireworks, or last month's new
subdivision.

## Land manager

PAD-US polygons normalized to eight manager classes (ADR-0004). The name
shown is who manages the land per PAD-US — it is a boundary dataset, not a
permission system. Access rules, hours, and permits come from the managing
agency; the UI links to them rather than asserting anything.

## Cloud forecast

Open-Meteo hourly total cloud cover for the point, averaged over the
moon-free window(s). Each hourly value stands for the half hour either side
of its timestamp, so a window shorter than an hour still gets its nearest
hour. Fetched live in your browser with no key; carries its own attribution
and model-run freshness in the provenance panel.

## Freshness

Every layer's manifest carries a publication date; one uniform convention
(fresh / aging / stale / unavailable; ADR-0006) turns that date into the
status shown next to each number. Failed feeds show last known good values
with their age, never blanks.
