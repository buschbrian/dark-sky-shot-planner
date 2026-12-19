#!/usr/bin/env bash
# Download astrometry.net 4100-series index files for the night-photo pipeline.
# Default 4110-4119 (~44 MB) covers wide-angle fields, about 10-130 degrees
# wide. Narrower lenses need smaller-scale files: pass a lower start, e.g. 4107.
#
# Usage: scripts/fetch-astrometry-index.sh [first-index]
set -euo pipefail
cd "$(dirname "$0")/.."
start="${1:-4110}"
dir=data/astrometry-index
mkdir -p "$dir"
for n in $(seq "$start" 4119); do
  file="$dir/index-$n.fits"
  [[ -f "$file" ]] && continue
  echo "fetching index-$n.fits"
  curl -sfL -o "$file" "http://data.astrometry.net/4100/index-$n.fits"
done
du -sh "$dir"
