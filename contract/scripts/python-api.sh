#!/usr/bin/env bash
# Runs the Python API on :8000 against the contract database, Redis and Mailpit, with the same
# secrets the Worker reads from api/.dev.vars.example. Jobs run in-process, so mail is sent
# right away. Needs `uv sync` in server/ and scripts/tls.sh.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PG="${PG_HOST_PORT:-postgres:postgres@localhost:5432}"

set -a
# shellcheck disable=SC1091
. "$ROOT/api/.dev.vars.example"
set +a

export DATABASE_URL="postgresql+asyncpg://$PG/${CONTRACT_DB:-contract}"
# The suite's own Redis, flushed before each file: the same CONTRACT_REDIS_URL src/state.ts reads.
redis_url="${CONTRACT_REDIS_URL:-redis://localhost:6380}"
eval "$(node -e '
  const u = new URL(process.argv[1]);
  const q = (v) => "\x27" + v.replace(/\x27/g, "\x27\\\x27\x27") + "\x27";
  console.log(`export REDIS_HOST=${q(u.hostname.replace(/^\[(.*)\]$/, "$1"))} REDIS_PORT=${q(u.port || "6379")}`);
  console.log(`export REDIS_USERNAME=${q(decodeURIComponent(u.username))} REDIS_PASSWORD=${q(decodeURIComponent(u.password))}`);
' "$redis_url")"
export CORS_ORIGIN=http://localhost:3001
export ALLOWED_ORIGINS=http://localhost:3000,http://localhost:3001
export MAIL_PROVIDER=smtp MAIL_HOST=localhost MAIL_PORT=1025 MAIL_USER=contract MAIL_PASS=contract
export MAIL_FROM=noreply@eventara.invalid
export STORAGE_BUCKET_NAME=eventara-uploads STORAGE_PUBLIC_URL=https://cdn.example.test
export SSL_CERT_FILE="$ROOT/contract/.tls/cert.pem"
export DEBUG=false

cd "$ROOT/server"
exec uv run --quiet uvicorn main:app --port "${PORT:-8000}"
