#!/usr/bin/env bash
# Assembles what Cloudflare publishes. Code, database rules and notes stay out of it.
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf dist; mkdir dist
cp -r index.html assets css js data culvers map primrose scooters parkway-raleigh parcel-finder dist/
find dist -name supabase -type d -prune -exec rm -r {} +
find dist -name '*.md' -delete
rm -f dist/data/geocode_cache.json
cp cloudflare/_worker.js cloudflare/__pass.js cloudflare/__signin.js cloudflare/__signin.html dist/
echo '<!DOCTYPE html><title>Not found</title><p>Not found.' > dist/404.html
sed -i "s#https://southatlanticsites.github.io/south-atlantic-sight-parcels/#/parcels/#" dist/js/app.js
grep -q "const BASE = '/parcels/'" dist/js/app.js || { echo "parcel address not switched"; exit 1; }
n=$(find dist -type f | wc -l); echo "$n files, $(du -sh dist | cut -f1)"
[ "$n" -lt 20000 ] || { echo "over the 20,000-file limit"; exit 1; }
[ -z "$(find dist -size +25M)" ] || { echo "file over 25 MB"; exit 1; }
