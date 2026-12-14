# Cloudflare API spike (step 1 of the AWS → Cloudflare plan)

Throwaway code to decide go or no-go on porting the FastAPI API to Hono on
Cloudflare Workers. **Results and the decision are in [RESULTS.md](RESULTS.md).**
Nothing here is deployed by CI, and nothing here is used by the running app.

| Question | Where |
| --- | --- |
| Can a Hono route read Postgres through Hyperdrive and return exactly what FastAPI returns? | `src/events.ts`, `test/events.contract.test.ts` |
| What does bcrypt cost on Workers, and does it read the Python hashes? | `src/hashing.ts`, `test/bcrypt.test.ts`, `bench/bcrypt-bench.mjs` |
| What replaces nh3? | `src/sanitize/`, `test/sanitize.test.ts` |
| Does a send through the Email Service binding work? | `src/mailer.ts`, `test/email.test.ts` |

## Layout

```text
contract/              What the Python API does today, recorded from the real code
  capture_python.py    Seeds Postgres through the SQLAlchemy models, records GET /events/public
  capture_nh3.py       Runs 55 inputs through server/app/core/sanitize.py (nh3)
  capture_bcrypt.py    Hashes with server/app/core/security/hashing.py, times Python bcrypt
  schema.sql seed.sql  The tables and rows the route reads (pg_dump of what the models create)
  golden/*.json        FastAPI's response for each request case
src/                   The Hono Worker
test/                  Vitest, run inside workerd by @cloudflare/vitest-plugin
bench/                 bcrypt timing against wrangler dev or a deployed Worker
scripts/               load-db.sh (local Postgres), check-remote.mjs (deployed Worker)
```

## Run it locally

Needs Node 22.19+ and a Postgres 16 on `localhost:5432` (user `postgres`, password `postgres`).

```bash
cd spikes/cf-api
npm ci
scripts/load-db.sh          # creates eventara_spike from contract/schema.sql + seed.sql
npm run typecheck
npm test                    # 29 tests in workerd
npm run bench:bcrypt        # starts wrangler dev, times bcrypt at cost 10, 11 and 12
npx wrangler deploy --dry-run --outdir dist   # bundle size, no account needed
```

`npm install` hits an npm resolver bug on vitest's optional peers, so `.npmrc`
sets `legacy-peer-deps=true`.

## Re-record the contract

From `server/`, with the server's settings in the environment (any values; the
DB must be the local one) and `DEBUG=False`, so 422 bodies have the production shape:

```bash
PYTHONPATH=. uv run --with httpx python ../spikes/cf-api/contract/capture_python.py
PYTHONPATH=. uv run python ../spikes/cf-api/contract/capture_nh3.py
PYTHONPATH=. uv run python ../spikes/cf-api/contract/capture_bcrypt.py
```

`capture_python.py` drops and recreates every table in `DATABASE_URL`. Point it at a scratch database.

## Run it on Cloudflare (needs your accounts: not done yet)

These steps use your Cloudflare and Supabase accounts, so they were left for you
to approve. The Email Service step also needs the domain, which isn't bought yet.

1. Supabase (Singapore): load `contract/schema.sql` and `contract/seed.sql` with
   `psql "<direct connection string>" -f ...`.
2. `npx wrangler login`, then
   `npx wrangler hyperdrive create eventara-spike --connection-string="<direct connection string>"`,
   and put the returned id in `wrangler.jsonc` in place of the zeros.
3. Workers Paid must be on: bcrypt at cost 12 needs far more than the Free plan's 10 ms of CPU.
4. `npx wrangler deploy`, then:
   - `node scripts/check-remote.mjs https://eventara-api-spike.<subdomain>.workers.dev`: contract and latency through Hyperdrive.
   - `BENCH_URL=https://... npm run bench:bcrypt` while `npx wrangler tail --format json` runs: the `cpuTime` of each request is the real CPU cost.
5. Email, once the domain is on Cloudflare and onboarded to Email Service: set
   `allowed_sender_addresses`, `MAIL_FROM` and `SPIKE_MAIL_TO` (a verified
   address) in `wrangler.jsonc`, deploy, and `curl -X POST https://.../spike/email`.
6. Afterwards: `npx wrangler delete` and `npx wrangler hyperdrive delete <id>`.
