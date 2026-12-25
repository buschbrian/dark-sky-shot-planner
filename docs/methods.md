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

## Terrain horizon

Within a site's `match_radius_m` of
a profile in `config/horizon-profiles/`, each 5-minute GC sample is compared
with the terrain at its azimuth, linearly interpolated between whole degrees.
The answer reports when the GC first clears the terrain, or that it is
already clear at the start of darkness, or that it stays behind the terrain;
plus the most it gets above it. Altitudes are geometric (no refraction) on
both sides. Azimuths a profile leaves blank count as flat, and the answer
says how many degrees were actually measured.

Everywhere else the skyline is calculated from elevation tiles between azimuths
120° and 240° (ADR-0016), on nights when the core is up in moonless darkness.
If the tiles cannot be loaded, the horizon is flat and the answer says so. The
moon and the trip finder always use a flat horizon.

Measured profiles come from a DEM skyline analysis or from a plate-solved night photo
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

## City glow ("how dark is this spot?")

The light-pollution pipeline averages VIIRS radiance to 0.05° blocks and, for
each point of a 0.1° lattice, sums every block within 200 km weighted by
area × distance^-2.5 (Walker's law, softened within 3 km). The client reads the
nearest lattice point and labels it from `sky_glow` in config (ADR-0014).
**This is a relative estimate from an annual average**, not a sky-quality
reading: it leaves out terrain, haze, and lights outside the area of interest.

## Trip finder ranking

For each place and night: moon-free dark minutes, and the part of them with the
Galactic Center at or above the configured altitude (10-minute samples, flat
horizon). If any night compared has 30 or more core minutes the ranking uses
core minutes, otherwise dark minutes. In the 7-night view those are multiplied
by the forecast clear share, but only when the forecast covers every place and
night. A place's rank comes from its best night, rounded to 30 minutes; ties go
to the lower glow index. Places at or above `noticeable_index` come last.

## Land manager

The point is looked up in the USGS-hosted PAD-US 4.1 fee-manager service. The
answer gives the unit, the manager, the public access PAD-US lists and the year
of the boundary record. No record is reported as "treat it as private", never
as open. PAD-US is a boundary dataset, not a permission system: access rules,
hours and permits come from the managing agency. The map groups managers into
classes (ADR-0004).

## Cloud forecast

Open-Meteo hourly total cloud cover for the point, averaged over the
moon-free window(s). Each hourly value stands for the half hour either side
of its timestamp, so a window shorter than an hour still gets its nearest
hour. Fetched live in your browser with no key; carries its own attribution
and model-run freshness in the provenance panel.

## Verdict and timeline

The verdict uses the rules in ADR-0015. It works on the longest unbroken run of
forecast hours, inside the moonless dark windows still to come, with cloud at
or below 30%. The timeline runs from sunset to sunrise (sun's center at
−0.833°). Its core row is sampled every 5 minutes, at or above the configured
altitude and above the terrain where that has been measured.

## Freshness

Every layer's manifest carries a publication date; one uniform convention
(fresh / aging / stale / unavailable; ADR-0006) turns that date into the
status shown next to each number. Failed feeds show last known good values
with their age, never blanks.
