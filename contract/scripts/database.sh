#!/usr/bin/env bash
# Creates the contract database (dropping it if it exists) and applies api/db's migrations.
#   PG_URL=postgres://postgres:postgres@localhost:5432 scripts/database.sh
# It drops only a database named "contract" on localhost, 127.0.0.1 or ::1, like the suite's
# own resets (src/guard.ts); set CONTRACT_ALLOW_REMOTE_RESET=1 to drop another on purpose.
set -euo pipefail
PG_URL="${PG_URL:-postgres://postgres:postgres@localhost:5432}"
DB="${CONTRACT_DB:-contract}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

if [[ "${CONTRACT_ALLOW_REMOTE_RESET:-}" != "1" ]]; then
  host="$(node -e 'console.log(new URL(process.argv[1]).hostname)' "$PG_URL")"
  case "$host" in
    localhost | 127.0.0.1 | "[::1]") ;;
    *) echo "Refusing to drop $DB: host $host is not localhost, 127.0.0.1 or ::1. Set CONTRACT_ALLOW_REMOTE_RESET=1 to drop it anyway." >&2; exit 1 ;;
  esac
  if [[ "$PG_URL" == *\?* ]]; then
    echo "Refusing to drop $DB: PG_URL has query parameters, which can name another host. Set CONTRACT_ALLOW_REMOTE_RESET=1 to drop it anyway." >&2; exit 1
  fi
  if [[ "$DB" != "contract" ]]; then
    echo "Refusing to drop $DB: it is not named \"contract\". Set CONTRACT_ALLOW_REMOTE_RESET=1 to drop it anyway." >&2; exit 1
  fi
fi

psql "$PG_URL/postgres" -q -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"$DB\" WITH (FORCE)" -c "CREATE DATABASE \"$DB\""
(cd "$ROOT/api" && DATABASE_URL="$PG_URL/$DB" node db/migrate.mjs --seed)
