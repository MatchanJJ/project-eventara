#!/bin/sh
# (Re)create the spike database from contract/schema.sql and contract/seed.sql.
# Usage: scripts/load-db.sh [admin-url]   (default postgres://postgres:postgres@localhost:5432/postgres)
set -eu
ADMIN_URL="${1:-postgres://postgres:postgres@localhost:5432/postgres}"
DB=eventara_spike
DIR="$(cd "$(dirname "$0")/.." && pwd)"
psql "$ADMIN_URL" -qc "drop database if exists $DB" -c "create database $DB"
DB_URL="$(echo "$ADMIN_URL" | sed "s#/[^/]*\$#/$DB#")"
psql "$DB_URL" -q -v ON_ERROR_STOP=1 -f "$DIR/contract/schema.sql" -f "$DIR/contract/seed.sql"
echo "loaded $DB_URL"
