import { Hono } from "hono";
import { events } from "./events";
import { DEFAULT_COST, hashString, PasswordTooLongError, verifyHash } from "./hashing";
import { EmailServiceMailer } from "./mailer";
import { candidates } from "./sanitize";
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
