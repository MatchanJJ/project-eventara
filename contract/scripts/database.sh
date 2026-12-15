#!/usr/bin/env bash
# Creates the contract database (dropping it if it exists) and applies api/db's migrations.
#   PG_URL=postgres://postgres:postgres@localhost:5432 scripts/database.sh
set -euo pipefail
PG_URL="${PG_URL:-postgres://postgres:postgres@localhost:5432}"
DB="${CONTRACT_DB:-contract}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
psql "$PG_URL/postgres" -q -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS $DB WITH (FORCE)" -c "CREATE DATABASE $DB"
(cd "$ROOT/api" && DATABASE_URL="$PG_URL/$DB" node db/migrate.mjs --seed)
