# ADR-0014: Trip finder, live land lookup, and modelled city glow

**Status:** accepted · **Date:** 2026-12-25

## Decision

1. **The home view ranks places.** It compares the curated dark-sky places and
   the reader's saved spots over 7 or 30 nights. The measure is moon-free
   minutes with the Galactic Center at a useful altitude, or moon-free dark
   minutes when the core is out of season on every night compared. Differences
   under 30 minutes go to the darker sky, and places with a glow index of 1 or
   more are listed last.
2. **Clouds count for every night or for none.** They multiply the minutes by
   the forecast clear share in the 7-night view. The 30-night view leaves them
   out and says so.
3. **The land answer is a live point query** to the USGS-hosted PAD-US 4.1
   fee-manager service. The map layer is built from the same service.
4. **City glow is modelled from surrounding lights**, not read from the spot's
   own pixel: radiance within 200 km weighted by distance^-2.5.
5. **Times are shown in the spot's own zone**, from `@photostructure/tz-lookup`
   (CC0, 88 kB unpacked).
6. **Saved spots stay in the browser** (localStorage). There is no account.

## Why

- The old brightness grid kept 1 pixel in every 25 km. Flagstaff fell on an
  unlit pixel and was labelled "Pristine dark sky", as were all 21 places. Even
  a perfect pixel read would miss glow from a city over the horizon.
- The old land lookup read whatever polygon was drawn on the map at that
  moment, so it was blank off screen, and the import dropped every
  MultiPolygon. The service is exact, needs no token and allows browser
  requests.
- Mixing forecast and unforecast nights in one ranking would need an invented
  cloud value for the unknown ones.

## Alternatives considered

- **Bulk PAD-US geodatabase** (1.5 GB): exact, but heavy for a monthly job. The
  service returns the region already generalized in about 90 seconds.
- **Falchi 2016 atlas**: forbidden; see data-licensing.md.
- **A single 0-100 score**: hides the reason a place ranks where it does.

## Consequences

- The glow index is relative. It is not a sky-quality-meter value, ignores
  terrain and haze, and misses lights outside the area of interest. Its label
  thresholds (`sky_glow` in config) were set by checking the ordering of known
  sites and are a judgment call.
- If the PAD-US service is down, the land row says so and nothing is guessed.
- Parcels under 600 acres are left off the map; the point answer has them.
- `skyglow-grid.json` first appears after a **Data refresh** run. Until then
  the app leaves the city-glow row out and no place is listed last for glow.
