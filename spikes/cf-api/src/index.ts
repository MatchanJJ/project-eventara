import { Hono } from "hono";
import { events } from "./events";
import { DEFAULT_COST, hashString, PasswordTooLongError, verifyHash } from "./hashing";
import { EmailServiceMailer } from "./mailer";
import { candidates } from "./sanitize";
import { createSql } from "./db";
import { QueryValidationError } from "./validation";

const app = new Hono<{ Bindings: Env }>();

app.route("/", events);

// ── Spike-only routes ────────────────────────────────────────────────────────

/** Baseline for timing: the same round trip with no work. */
app.get("/spike/noop", (c) => c.json({ ok: true }));

/** Hash one password at a given cost: the bench times this from outside the Worker. */
app.post("/spike/bcrypt/hash", async (c) => {
  const { password, cost } = await c.req.json<{ password: string; cost?: number }>();
  const hash = await hashString(password, cost ?? DEFAULT_COST);
  return c.json({ hash });
});

app.post("/spike/bcrypt/verify", async (c) => {
  const { password, hash } = await c.req.json<{ password: string; hash: string }>();
  return c.json({ ok: await verifyHash(password, hash) });
});

app.post("/spike/sanitize/:candidate", async (c) => {
  const candidate = candidates[c.req.param("candidate")];
  if (!candidate) return c.json({ success: false, message: "Unknown candidate" }, 404);
  const { value } = await c.req.json<{ value: string }>();
  return c.json({ sanitize_html: await candidate.sanitizeHtml(value), strip_html: await candidate.stripHtml(value) });
});

/**
 * Times the route's queries from inside the Worker. Worker clocks advance across
 * I/O, so these are real round trips from this data centre through Hyperdrive.
 * `colo` is the Cloudflare data centre that ran the request.
 */
app.get("/spike/db-timing", async (c) => {
  const runs = Math.min(Number(c.req.query("runs") ?? 10), 50);
  const sql = createSql(c.env);
  try {
    const t0 = Date.now();
    await sql`select 1`;
    const connectAndFirstQueryMs = Date.now() - t0;
    const query = (n: number) => sql`
      select id, title from events
      where status = 'POSTED' and title ilike ${`%${n}%`}
      order by start_date limit 9`; // varies per run so Hyperdrive's cache can't answer it
    const samples: number[] = [];
    for (let i = 0; i < runs; i++) {
      const t = Date.now();
      await query(i);
      samples.push(Date.now() - t);
    }
    const cached: number[] = [];
    for (let i = 0; i < runs; i++) {
      const t = Date.now();
      await sql`select id, title from events where status = 'POSTED' order by start_date limit 9`;
      cached.push(Date.now() - t);
    }
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    return c.json({
      colo: (c.req.raw.cf as { colo?: string } | undefined)?.colo ?? null,
      connect_and_first_query_ms: connectAndFirstQueryMs,
      uncached_query_ms: { median: median(samples), samples },
      repeated_query_ms: { median: median(cached), samples: cached },
    });
  } finally {
    c.executionCtx.waitUntil(sql.end());
  }
});

/** Sends one test email to SPIKE_MAIL_TO through Email Service. */
app.post("/spike/email", async (c) => {
  const mailer = new EmailServiceMailer(c.env.EMAIL, c.env.MAIL_FROM);
  const sent = await mailer.send({
    to: c.env.SPIKE_MAIL_TO,
    subject: "Eventara Workers spike: test send",
    text: "If you can read this, Cloudflare Email Service can send for Eventara.",
    html: "<p>If you can read this, <strong>Cloudflare Email Service</strong> can send for Eventara.</p>",
  });
  return c.json({ success: true, messageId: sent.messageId });
});

// ── Errors, in the Python API's shapes (main.py) ─────────────────────────────

app.notFound((c) => c.json({ success: false, message: "Not Found" }, 404));

app.onError((err, c) => {
  if (err instanceof QueryValidationError) {
    return c.json({ success: false, message: "Validation failed.", errors: err.errors }, 422);
  }
  if (err instanceof PasswordTooLongError) {
    return c.json({ success: false, message: err.message }, 400);
  }
  console.error(err);
  return c.json({ success: false, message: "An unexpected error occurred" }, 500);
});

export default app;
