#!/usr/bin/env bash
# Check that db/migrations and db/seeds build the same database as the Python server.
#
# Builds two throwaway databases on one Postgres server:
#   check_models  Base.metadata.create_all, then server/seeds/rbac_user_management.py
#   check_sql     npm run db:setup (every migration, then the seeds)
# and fails if their schemas (pg_dump --schema-only) or their RBAC rows differ.
# Row level security and schema_migrations exist only on the SQL side, so they are left out.
#
# Run from api/ with uv, Node and the PostgreSQL client tools on PATH:
#   PG_URL=postgres://postgres:postgres@localhost:5432 db/compare-with-models.sh
set -euo pipefail

PG_URL="${PG_URL:-postgres://postgres:postgres@localhost:5432}"
API_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SERVER_DIR="$API_DIR/../server"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT

for db in check_models check_sql; do
  psql "$PG_URL/postgres" -q -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS $db" -c "CREATE DATABASE $db"
done

# The server's settings are read on import. Its seed needs only DATABASE_URL; the rest are dummies.
(
  cd "$SERVER_DIR"
  export DATABASE_URL="postgresql+asyncpg://${PG_URL#*://}/check_models"
  export JWT_ACCESS_TOKEN_SECRET=x JWT_REFRESH_TOKEN_SECRET=x JWT_VERIFICATION_TOKEN_SECRET=x
  export CORS_ORIGIN=http://localhost:3001 ADMIN_EMAIL=admin@example.test ADMIN_PASSWORD=x
  export MAIL_FROM=noreply@example.test MAIL_HOST=localhost MAIL_USER=x MAIL_PASS=x
  export STORAGE_PUBLIC_URL=https://cdn.example.test
  uv run --quiet python - <<'PY'
import asyncio

import app.infrastructure.database.models  # noqa: F401
from app.infrastructure.database.base import Base
from app.infrastructure.database.session import engine


async def main() -> None:
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    await engine.dispose()


asyncio.run(main())
PY
  uv run --quiet python -m seeds.rbac_user_management > /dev/null
)

(cd "$API_DIR" && DATABASE_URL="$PG_URL/check_sql" node db/migrate.mjs --seed > /dev/null)

schema() {
  pg_dump "$PG_URL/$1" --schema-only --no-owner --no-privileges --exclude-table=schema_migrations |
    grep -v -e '^--' -e '^\\restrict' -e '^\\unrestrict' -e 'SET (pg_attver=' -e 'ENABLE ROW LEVEL SECURITY' |
    cat -s
}

RBAC_ROWS="
  SELECT 'feature', slug, name, coalesce(description, ''), is_enabled::text FROM features
  UNION ALL SELECT 'role', name, coalesce(description, ''), is_default::text, is_system::text FROM roles
  UNION ALL SELECT 'permission', r.name, f.slug, p.action::text, p.effect::text
    FROM role_permissions p JOIN roles r ON r.id = p.role_id JOIN features f ON f.id = p.feature_id
  ORDER BY 1, 2, 3, 4"

status=0
for db in check_models check_sql; do
  schema "$db" > "$OUT/$db.schema.sql"
  psql "$PG_URL/$db" -Atc "$RBAC_ROWS" > "$OUT/$db.rbac.txt"
done

if diff -u "$OUT/check_models.schema.sql" "$OUT/check_sql.schema.sql"; then
  echo "schema: the migrations match the models ($(grep -c '^CREATE TABLE' "$OUT/check_sql.schema.sql") tables)"
else
  echo "schema: the migrations differ from the models (- models, + migrations). Add a migration." >&2
  status=1
fi

if diff -u "$OUT/check_models.rbac.txt" "$OUT/check_sql.rbac.txt"; then
  echo "rbac: db/seeds/rbac.sql matches server/seeds/rbac_user_management.py ($(wc -l < "$OUT/check_sql.rbac.txt") rows)"
else
  echo "rbac: db/seeds/rbac.sql differs from the Python seed. Run: uv run --project server python api/db/generate.py rbac" >&2
  status=1
fi

for db in check_models check_sql; do
  psql "$PG_URL/postgres" -q -c "DROP DATABASE $db"
done
exit $status
