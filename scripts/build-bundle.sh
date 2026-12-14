#!/usr/bin/env bash
# Builds the offline bundle: the committed app, its production dependencies, and a checksum file.
# A bundle installs and runs on a machine with no internet access. That machine needs Node 22.13+ and PostgreSQL 16.
# Usage: [CC3_SIGNING_KEY=<key id>] scripts/build-bundle.sh [output folder]   (default: dist/)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-$ROOT/dist}"
VERSION="$(node -p "require('$ROOT/package.json').version")"
NAME="cc3-$VERSION"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

mkdir -p "$STAGE/$NAME" "$OUT"
# Only committed files go in, so local data, .env files and uncommitted work stay out of the bundle.
git -C "$ROOT" archive HEAD | tar -x -C "$STAGE/$NAME"
# Production dependencies only. The lockfile pins every version.
(cd "$STAGE/$NAME" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund >/dev/null)

tar -C "$STAGE" -czf "$OUT/$NAME.tar.gz" "$NAME"
(cd "$OUT" && sha256sum "$NAME.tar.gz" > "$NAME.tar.gz.sha256")
# Release signature. Set CC3_SIGNING_KEY to the key ID of the release key to sign with.
if [ -n "${CC3_SIGNING_KEY:-}" ]; then
  gpg --batch --yes --local-user "$CC3_SIGNING_KEY" --detach-sign --armor --output "$OUT/$NAME.tar.gz.asc" "$OUT/$NAME.tar.gz"
  echo "Signature: $OUT/$NAME.tar.gz.asc"
else
  echo "Warning: CC3_SIGNING_KEY is not set, so this bundle is not signed. Release builds must set it." >&2
fi
echo "Bundle: $OUT/$NAME.tar.gz"
echo "Checksum: $OUT/$NAME.tar.gz.sha256"
