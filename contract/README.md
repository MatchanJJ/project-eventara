# API contract tests

HTTP tests that send the same requests to the Python API in [`server/`](../server) and to
the Hono Worker in [`api/`](../api). Each reply is compared with a golden file in
[`golden/`](golden), recorded from the Python API. A module is ported when its golden files
pass against the Worker unchanged, which is how the frontends are kept from noticing the
move.

## What it covers

| File | Module | What it pins |
| --- | --- | --- |
| `tests/core.test.ts` | `core` | `/`, `/health`, 404 and 405 bodies, HEAD and OPTIONS, the security headers, CORS |
| `tests/routes.test.ts` | every module | The 133-route inventory from OpenAPI; the answer of each of the 110 secured routes to no token, a malformed token and a refresh token |
| `tests/auth.test.ts` | `auth` | The ten `/auth` routes: success, refusals and validation, the mails they send, cookies, expired and forged tokens, lockout, the login rate limit |
| `tests/account-settings.test.ts` | `account-settings` | The account settings under `/user`: profile and its update, my events and events attended, login history, password change, account deletion and its cancellation by signing in, and the refusals for inactive, unverified, deleted and missing accounts |

The cases come from the scenarios in `server/tests/functional`, which test the use cases
with mocked repositories; here they go through HTTP, the database and the mail server.
The other modules' cases are recorded at the start of each port step, before the port.

## Run it against the Python API

Needs Docker, Node 22.19+, uv and the PostgreSQL client.

```bash
cd api && docker compose up -d && npm ci && cd ..   # Postgres on :5432
cd server && uv sync && cd ..
cd contract
npm ci
scripts/tls.sh                  # certificate for Mailpit's STARTTLS
docker compose up -d            # Redis on :6380, Mailpit on :1025 and :8025
scripts/database.sh             # the contract database, from api/db
scripts/python-api.sh &         # the Python API on :8000
npm test
```

## Run it against the Worker

Needs Docker and Node 22.19+, and no Cloudflare account.

```bash
cd api && docker compose up -d && npm ci && cd ..   # Postgres on :5432
cd contract
npm ci
scripts/tls.sh                  # certificate for Mailpit's STARTTLS
docker compose up -d mailpit    # the Worker's mail is relayed here to be read
scripts/database.sh             # the contract database, from api/db
scripts/worker-api.sh &         # the Worker on :8787 under wrangler dev
CONTRACT_TARGET=hono npm test   # only the modules in src/ported.ts; the rest are skipped
```

## Recording

`npm run record` (vitest `--update`) rewrites the golden files from the Python API. Record
only from Python, and read the diff: a golden file is the contract the port must meet.
CI never writes golden files, so a missing or changed one fails there.

To port a module: record its cases from Python first, then add it to `HONO_PORTED` in
[`src/ported.ts`](src/ported.ts) in the PR that ports it.

## How it works

- **Normalizing** ([`src/normalize.ts`](src/normalize.ts)): values that change between runs
  are replaced with placeholders that keep their format (`<jwt>`, `<uuid:1>`,
  `<now|Z>`, `<fixture:user:admin>`). Object keys are sorted. Cookies are parsed into
  name, value and attributes, since a browser ignores attribute order and case.
- **Safety**: the resets below run only on a local database (localhost, 127.0.0.1 or ::1)
  named `contract`, read from `CONTRACT_DATABASE_URL` rather than `DATABASE_URL`, and on a
  local Redis, by default the suite's own on :6380, never a dev server's on :6379.
  `CONTRACT_REDIS_URL` names it for both the suite and `scripts/python-api.sh`
  ([`src/guard.ts`](src/guard.ts)). Anything else is refused unless
  `CONTRACT_ALLOW_REMOTE_RESET=1` is set.
- **State**: before each file, the database is emptied, the RBAC seed applied again and the
  fixtures inserted ([`src/fixtures.ts`](src/fixtures.ts): a verified account per role, and
  accounts that are unverified, inactive, deleted, locked or past their deletion grace
  period). The API's own state is reset too, or login rate limits and codes would carry
  over from the run before: Redis for Python, and for the Worker every table of every
  Durable Object, through the local explorer API of `wrangler dev`
  ([`src/explorer.ts`](src/explorer.ts)). Files run one at a time.
- **Sessions** ([`src/session.ts`](src/session.ts)): sign in through `/auth/login`, the code
  in the login mail, and `/auth/login/verify`, once per run per user.
- **Mail** ([`src/mail.ts`](src/mail.ts)): the Python API sends SMTP to Mailpit, which the
  suite reads over its HTTP API. The Worker sends through its Email binding, which
  `wrangler dev` keeps in memory and lists on its explorer API with the HTML only; the suite
  relays each mail to Mailpit and reads it back, so Mailpit derives the plain text of both
  APIs' mail the same way. A test skips the mail that was there before its request by id,
  never by time, so a mail still on its way from the request before is not taken for its own.
- **Expired and forged tokens** ([`src/jwt.ts`](src/jwt.ts)): a real token re-signed with a
  past `exp`, or with the wrong key, using the development secrets both APIs share.

## Findings so far

- The Worker sent no `Access-Control-Max-Age`; it now sends 600 like Starlette.
- In the Python API, a wrong login code burns the code, so the right code fails afterwards.
- `main.py`'s `HTTPException` handler dropped the exception's headers, so `Retry-After` and
  `WWW-Authenticate` never reached clients. Fixed in #76; the goldens include both.
