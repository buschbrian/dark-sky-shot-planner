# ADR-0015: A go, maybe or no verdict that names its reason

**Status:** accepted · **Date:** 2026-12-25

## Decision

Each spot answer opens with one word and what limits the night, over a
sunset-to-sunrise timeline of darkness, moon, core and hourly cloud.

- **Go** needs every check to pass: two moonless dark hours in a row with cloud
  at or below 30%, a forecast no more than 5 days out, glow below
  `noticeable_index`, and land PAD-US lists as open.
- **No** when any one of these holds: less than an hour of moonless dark left,
  no hour-long gap with cloud at or below 70%, a city sky (the top glow class),
  land listed as closed, or the night is over.
- **Maybe** is everything between, and anything unknown.

Every reason is shown. The thresholds are constants in
`app/src/night/verdict.ts`.

## Why

- A number of dark minutes still leaves the reader to weigh clouds, glow and
  access. The word does that; the reasons let them disagree with it.
- The longest clear stretch is used, not the night's average: a sky that is
  clear until 1:30 and then overcast averages out as a bad night.
- An unknown never counts as good news, as with missing cloud hours.

## Alternatives considered

- **A 0-100 score**: hides the limiting factor (also rejected in ADR-0014).
- **Requiring the Milky Way core**: every winter night would be a no. The
  verdict says whether the core is up during the stretch instead.
- **A verdict for each place in the trip finder**: needs a land lookup per
  place on every visit. The finder keeps ranking by hours.

## Consequences

- The thresholds are judgment calls, not measurements. Adjust them against
  real nights.
- "Go" is about sky and listed access. It does not cover roads, night closures
  or weather other than cloud, and never says someone may camp.
- Where city glow is unknown, the verdict does not mention it.
