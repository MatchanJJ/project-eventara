import { Hono } from "hono";
import { events } from "./events";
import { QueryValidationError } from "./validation";

const app = new Hono<{ Bindings: Env }>();

app.route("/", events);

// ── Errors, in the Python API's shapes (main.py) ─────────────────────────────

app.notFound((c) => c.json({ success: false, message: "Not Found" }, 404));

app.onError((err, c) => {
  if (err instanceof QueryValidationError) {
    return c.json({ success: false, message: "Validation failed.", errors: err.errors }, 422);
  }
  console.error(err);
  return c.json({ success: false, message: "An unexpected error occurred" }, 500);
});

export default app;
