#!/usr/bin/env bash
# Starts CC3 from an unpacked offline bundle. No internet access is needed.
# Usage: DATABASE_URL=postgres://... [PORT=3000] scripts/install-bundle.sh
# Before unpacking, verify the archive: sha256sum -c cc3-<version>.tar.gz.sha256
set -euo pipefail
cd "$(dirname "$0")/.."
node -e 'const [a, b] = process.versions.node.split(".").map(Number); if (a < 22 || (a === 22 && b < 13)) { console.error("CC3 needs Node 22.13 or newer."); process.exit(1); }'
: "${DATABASE_URL:?Set DATABASE_URL to the PostgreSQL connection string}"
exec node server.js
