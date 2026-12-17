#!/usr/bin/env bash
# Runs a command inside a network namespace that has only loopback, with a fresh PostgreSQL 16 on 127.0.0.1:5434.
# Any call to the internet fails here, so a passing run proves the app does not depend on it.
# Usage (as root): unshare -n scripts/airgap-check.sh <command> [args...]
# The command sees DATABASE_URL and TEST_DATABASE_URL pointing at that database.
set -euo pipefail
[ "$(ip -o link | wc -l)" -eq 1 ] || { echo "Run this under: unshare -n" >&2; exit 1; }
ip link set lo up
PGBIN=/usr/lib/postgresql/16/bin
PGDATA=/var/lib/postgresql/airgap-test
rm -rf "$PGDATA"; mkdir -p "$PGDATA"; chown postgres:postgres "$PGDATA"; chmod 700 "$PGDATA"
PGURL=postgres://cc3:cc3pass@127.0.0.1:5434/cc3_test
setpriv --reuid=postgres --regid=postgres --clear-groups bash -c "
  $PGBIN/initdb -D $PGDATA -U postgres --auth=trust >/tmp/airgap-initdb.log 2>&1 &&
  $PGBIN/pg_ctl -D $PGDATA -w -o '-c listen_addresses=127.0.0.1 -p 5434 -c unix_socket_directories=/tmp' -l /tmp/airgap-pg.log start >/dev/null 2>&1 &&
  psql -h 127.0.0.1 -p 5434 -U postgres -c \"CREATE ROLE cc3 LOGIN CREATEDB PASSWORD 'cc3pass'\" -c 'CREATE DATABASE cc3_test OWNER cc3' >/dev/null
" || { echo "PostgreSQL setup failed" >&2; tail -3 /tmp/airgap-initdb.log >&2; exit 1; }
status=0
DATABASE_URL="$PGURL" TEST_DATABASE_URL="$PGURL" "$@" || status=$?
setpriv --reuid=postgres --regid=postgres --clear-groups $PGBIN/pg_ctl -D $PGDATA -m immediate stop >/dev/null 2>&1 || true
exit $status
