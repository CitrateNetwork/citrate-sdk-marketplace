#!/usr/bin/env bash
# CI and release must use the same clean publish build. A normal directory
# pack would run the development prepare script and restore the source maps.
set -euo pipefail
npm run prepublishOnly >&2
archive=$(npm pack --ignore-scripts --silent)
entries=$(tar -tzf "$archive")
if grep -Eq '\.map$' <<< "$entries"; then
  echo "Refusing Marketplace release archive with source maps" >&2
  exit 1
fi
for entry in package/dist/index.js package/dist/index.d.ts; do
  if ! grep -Fxq "$entry" <<< "$entries"; then
    echo "Missing Marketplace entry point: $entry" >&2
    exit 1
  fi
done
printf '%s\n' "$archive"
