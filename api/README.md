# Eventara API on Cloudflare Workers

The Hono port of the FastAPI API in [`server/`](../server), following the
AWS → Cloudflare migration plan. Routes move over one module at a time; until a
module is ported, the Python API stays the reference. Nothing is deployed yet:
everything runs locally under `wrangler dev`, where Miniflare emulates each
Cloudflare service.

## Bindings

| Binding | Cloudflare service | Replaces | Locally |
| --- | --- | --- | --- |
| `HYPERDRIVE` | Hyperdrive → Supabase Postgres | RDS | The Docker Postgres in `docker-compose.yml` (`localConnectionString`) |
| `UPLOADS` | R2 | S3 + CloudFront | Files under `.wrangler/state` |
| `JOBS` | Queues, with `eventara-jobs-dlq` | SQS + worker Lambda | In-process queue; the consumer runs in the same Worker |
| `RATE_LIMITER` | Durable Objects | Redis (ElastiCache) | SQLite under `.wrangler/state` |
| `EMAIL` | Email Service | SES | Messages written to `.wrangler/tmp/email/` |
| Cron Triggers | Cron Triggers | EventBridge Scheduler | `curl "localhost:8787/__scheduled?cron=*/5+*+*+*+*"` with `--test-scheduled` |

## Run it

Needs Node 22.19+ and Docker.

```bash
cd api
npm ci
cp .dev.vars.example .dev.vars   # local secrets; never commit .dev.vars
docker compose up -d             # Postgres 16 on localhost:5432
npm run dev                      # http://localhost:8787
```

To fire a cron by hand, run `npx wrangler dev --test-scheduled` and call `/__scheduled?cron=<cron>`.

## Checks

```bash
npm run typecheck   # generates binding types from wrangler.jsonc, then tsc
npm test            # Vitest inside workerd, with every binding emulated
npm run build       # wrangler deploy --dry-run: bundles without an account
```

CI runs the same three on every pull request that touches `api/`.

## Layout

```text
src/index.ts              Worker entry: fetch, queue and scheduled handlers, Durable Object exports
src/app.ts                Hono app: security headers, CORS, / and /health; route modules mount here
src/http.ts               Error responses in main.py's shapes (422, 500) and Starlette's (404, 405)
src/config.ts             Settings from Wrangler vars, with the Python settings' rules
src/jobs/queue.ts         Job producer and consumer; handlers register by job type
src/jobs/schedules.ts     Crons → jobs (the five EventBridge schedules)
src/durable/rate-limiter.ts  Fixed-window counter Durable Object
src/mail.ts               Mailer interface + Email Service implementation
```

## Notes

- **Secrets** (`JWT_*`, `ADMISSION_TOKEN_SECRET`, `ADMIN_*`) live in `.dev.vars`
  locally and will be set with `wrangler secret put` on deploy. The tests read
  `.dev.vars.example`.
- **Placeholders:** the Hyperdrive id and the `.invalid` sender address in
  `wrangler.jsonc` are filled in when the Cloudflare account and the domain exist.
- **Status syncs** run every 15 minutes instead of every minute, as the plan decided.
- **npm:** `.npmrc` sets `legacy-peer-deps=true` to get past an npm resolver bug
  with Vitest's optional peer dependencies.
