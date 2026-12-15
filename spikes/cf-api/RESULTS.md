# Spike results: FastAPI → Hono on Cloudflare Workers

**Decision: go, with three checks still to run on real accounts.** Everything
that can be tested without your Cloudflare and Supabase accounts or the domain
worked. A Hono route returns byte-for-byte what FastAPI returns, bcryptjs reads
the Python hashes and costs about 275 ms of CPU per login, and sanitize-html
replaces nh3 with no gaps on editor content. Nothing found argues for the
Containers fallback. The checks still open (Hyperdrive to Supabase, CPU in
production, a real Email Service send) are listed at the end, with what would
change the decision.

Run on 14 December 2026 in a Linux container (4 vCPU Xeon @ 2.30 GHz),
workerd 1.20261208.1, wrangler 4.173.1, Hono 5.0.3, postgres.js 4.3.0, Postgres 16.

## Results

| Check | Result | Status |
| --- | --- | --- |
| Hono route through Hyperdrive | `GET /events/public` matches FastAPI on 12 of 12 recorded cases, 422 errors included | Passed locally |
| bcrypt on Workers | Cost 12: 275 ms per hash, 279 ms per verify (Python's C bcrypt: 232 ms); verifies every Python hash | Passed locally |
| HTML sanitizer | sanitize-html: safe on 110 of 110 outputs, same as nh3 on all 78 non-attack outputs | Passed |
| Email Service send | Code and binding work against the local simulator | Blocked: domain not bought |

## 1. Hono route through Hyperdrive

`src/events.ts` ports `GET /events/public`: paginated, searchable, with the
fallback to past events and a join from sessions to venues. The contract is
recorded from the real code, not written by hand. `contract/capture_python.py`
seeds Postgres through the SQLAlchemy models, calls the real FastAPI route and
saves each response. The Hono route, running in workerd with a Hyperdrive
binding, must return the same JSON (`toStrictEqual`). It does for all 12 cases:
default, paging, past the last page, search, case-insensitive search, `%` in a
search, the fallback to past events, no match, an empty `q`, and two 422s.

What the port had to get right, and the next steps will meet again:

- **Enums are stored by name.** SQLAlchemy writes `'POSTED'`; the API returns
  `"posted"`. Every enum column needs the same mapping.
- **Timestamps can't go through JS `Date`.** Pydantic prints microseconds
  (`09:03:00.001500Z`) and `Date` keeps milliseconds. The port reads timestamps
  as text and formats them. A test with a microsecond row catches a regression.
- **FastAPI's 422 body** (`{success, message, errors: [{loc, msg, type}]}` with
  Pydantic's messages) needs a small validation helper (`src/validation.ts`).
  The step 4 contract suite should cover it for every route.
- **Quirks kept on purpose:** `q` goes into `ILIKE` unescaped, so `%` and `_`
  act as wildcards. This route always returns `registered_count: 0`; the detail
  route fills it, and the list cards only use `max_slots`.

**Not measured yet:** Hyperdrive in front of Supabase. Locally, Miniflare
connects the binding straight to Postgres, so the test proves the code and the
driver (postgres.js over the Workers socket API), not Hyperdrive's pooling,
caching or the Manila → Singapore latency.

## 2. bcrypt on Workers

`bcryptjs` (pure JS) in workerd, timed from outside the Worker, minus a no-op
request. Timers inside a Worker don't advance during pure CPU work. Medians of
11 runs; run `npm run bench:bcrypt` to repeat.

| Cost | bcryptjs hash (ms) | bcryptjs verify (ms) | Python bcrypt 5.0, C (ms) |
| --- | --- | --- | --- |
| 10 | 74 | 72 | 58 |
| 11 | 137 | 138 | 116 |
| 12 (the API's default) | 275 | 279 | 232 |

- **Fits on Workers Paid.** The CPU limit is 30 s per request by default. About
  100,000 logins or OTP checks a month use 28 million CPU-ms, inside the 30
  million included. It cannot run on the Free plan (10 ms of CPU), which the
  plan already rules out.
- **Compatible.** bcryptjs verifies every `$2b$12$` hash made by
  `server/app/core/security/hashing.py`, including non-ASCII passwords.
- **One behaviour to keep:** Python's bcrypt 5 refuses passwords over 72 bytes.
  bcryptjs silently truncates them, so `src/hashing.ts` refuses them too, by
  bytes, not characters.
- **Production CPU is not measured.** Cloudflare's CPUs may be faster or slower
  than this container. `wrangler tail` shows the real `cpuTime` per request
  (README, "Run it on Cloudflare").
- With no users yet, cost 11 would halve the CPU. I'd keep 12 unless production
  numbers say otherwise.

## 3. Replacing nh3

`contract/capture_nh3.py` runs 55 inputs through the server's own
`sanitize_html` and `strip_html`: editor output, links, images, 16 attack
payloads and 15 cases of broken markup. Each candidate's output is parsed with
parse5, which follows the HTML spec as browsers do. It counts as safe when it
has no tag, attribute or URL scheme outside the server's allowlist, and as the
same as nh3 when both parse to the same tree.

| Candidate | Safe | Same as nh3: sanitize | Same as nh3: strip | Problems |
| --- | --- | --- | --- | --- |
| **sanitize-html 2.18** (pick) | 110 / 110 | 52 / 55 | 52 / 55 | All 6 misses are attack inputs: 4 drop more than nh3 (`<noscript>`, `<textarea>` content), 2 keep the text `x` of `<math><mi>x</mi></math>` |
| xss (js-xss) 1.0 | 110 / 110 | 46 / 55 | 49 / 55 | Loses text: `a < b and c > d` becomes `a  d` |
| HTMLRewriter (built in) | 110 / 110 | 53 / 55 | 54 / 55 | A streaming rewriter: can't close tags left open, left a stray `</noscript>` |

sanitize-html matches nh3 on everything the rich-text editor sends and is never
less safe on the rest, so it is the pick. The test suite enforces that. It
costs about 370 KiB of the bundle (with postcss and htmlparser2). The whole
Worker is 757 KiB, 191 KiB gzipped, far under the 10 MiB limit on Paid.

## 4. Email Service

`src/mailer.ts` puts the `send_email` binding behind the `Mailer` interface the
plan calls for, with Resend as the standby. `POST /spike/email` sends one
message. Locally, the binding accepts it, returns a message id and writes the
text and HTML parts to `.wrangler/tmp/email/`.

**Not done: a real send.** Email Service needs a domain on your Cloudflare
account, and the domain isn't bought yet. The sender (`noreply@eventara.invalid`)
and recipient are placeholders in `wrangler.jsonc`.

## Found on the way

- **The Alembic migrations can't build a fresh database.** The baseline
  migration (`2029f73df75b`) is empty, so `alembic upgrade head` on an empty
  database fails at the second migration (`relation "events" does not exist`).
  The spike built its schema with `Base.metadata.create_all`. Step 3 should take
  its baseline from the models the same way (see `contract/schema.sql`), not
  from the Alembic head.
- **Toolchain churn.** `@cloudflare/vitest-pool-workers` is now
  `@cloudflare/vitest-plugin`. npm 10 needs `legacy-peer-deps` for Vitest's
  optional peers. CommonJS packages (sanitize-html, xss) need Vitest's
  pre-bundling in tests, though not in Wrangler's build.

## Still to run, with your accounts

| Check | Needs | Would change the decision if |
| --- | --- | --- |
| Hyperdrive → Supabase (Singapore): `scripts/check-remote.mjs` against the deployed Worker | Cloudflare and Supabase accounts, Workers Paid | Hyperdrive can't reach Supabase's direct connection (it is IPv6 unless the IPv4 add-on is on; the pooler on port 5432 in session mode is the fallback), or reads from Manila take well over 100 ms |
| bcrypt CPU in production: `bench:bcrypt` with `BENCH_URL`, reading `cpuTime` in `wrangler tail` | Cloudflare account, Workers Paid | A login costs over 1 s of CPU. Even then, a lower cost or PBKDF2 through WebCrypto is the fix, not Containers |
| One Email Service send to a verified address | The domain, on Cloudflare and onboarded to Email Service | Sending doesn't work at all. Then Resend becomes the default, not the standby; the port is unaffected |

Of these, only the first could turn this into a no-go, and the fallback for it is
a different Supabase connection string, not a different platform.
