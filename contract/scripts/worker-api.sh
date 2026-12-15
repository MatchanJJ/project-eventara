#!/usr/bin/env bash
# Runs the Worker on :8787 under `wrangler dev` against the contract database, with the secrets
# in api/.dev.vars.example (a developer's own api/.dev.vars is not read) and the same public
# storage URL as scripts/python-api.sh. Its mail and Durable Objects stay in wrangler dev's
# memory and are read and reset through its local explorer API (src/explorer.ts), so no
# account is used. Needs `npm ci` in api/ and scripts/database.sh.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PG="${PG_HOST_PORT:-postgres:postgres@localhost:5432}"

cd "$ROOT/api"
export CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE="postgres://$PG/${CONTRACT_DB:-contract}"
export WRANGLER_SEND_METRICS=false
exec npx wrangler dev --port 8787 --env-file .dev.vars.example --var STORAGE_PUBLIC_URL:https://cdn.example.test "$@"
