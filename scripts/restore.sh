#!/usr/bin/env bash
# Restores a backup made by scripts/backup.sh.
# Usage: DATABASE_URL=postgres://... [UPLOAD_DIR=/path/to/uploads] scripts/restore.sh <backup-folder>
# Restore into an empty database or one you are willing to replace: existing CC3 tables are dropped first.
set -euo pipefail
: "${DATABASE_URL:?Set DATABASE_URL to the database to restore into}"
SRC="${1:?Give the backup folder that backup.sh wrote}"
(cd "$SRC" && sha256sum -c checksums.sha256)

pg_restore --clean --if-exists --no-owner --no-privileges --exit-on-error --dbname "$DATABASE_URL" "$SRC/database.dump"

if [ -n "${UPLOAD_DIR:-}" ] && [ -f "$SRC/uploads.tar.gz" ]; then
  mkdir -p "$UPLOAD_DIR"
  tar -C "$UPLOAD_DIR" -xzf "$SRC/uploads.tar.gz"
fi
echo "Restored $SRC"
