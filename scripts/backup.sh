#!/usr/bin/env bash
# Backs up the CC3 database and, if UPLOAD_DIR is set, the local photo folder.
# Usage: DATABASE_URL=postgres://... [UPLOAD_DIR=/path/to/uploads] scripts/backup.sh [destination]
# Photos stored in S3 are not copied here. Turn on bucket versioning or replication for those (see README).
set -euo pipefail
: "${DATABASE_URL:?Set DATABASE_URL to the PostgreSQL connection string}"
DEST="${1:-${BACKUP_DIR:-./backups}/$(date -u +%Y%m%dT%H%M%SZ)}"
mkdir -p "$DEST"

pg_dump --format=custom --no-owner --no-privileges --file "$DEST/database.dump" "$DATABASE_URL"

FILES="database.dump"
if [ -n "${UPLOAD_DIR:-}" ] && [ -d "$UPLOAD_DIR" ]; then
  tar -C "$UPLOAD_DIR" -czf "$DEST/uploads.tar.gz" .
  FILES="$FILES uploads.tar.gz"
fi

# Checksums let the restore refuse a damaged or edited backup.
(cd "$DEST" && sha256sum $FILES > checksums.sha256)
# Reading the table of contents confirms the dump is a valid archive.
pg_restore --list "$DEST/database.dump" > /dev/null
echo "Backup written to $DEST"
