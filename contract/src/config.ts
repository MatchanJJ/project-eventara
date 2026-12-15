// Which API the suite talks to, and the local services around it.

export type Target = "python" | "hono";

export const TARGET: Target = process.env.CONTRACT_TARGET === "hono" ? "hono" : "python";

// The Worker is reached on 127.0.0.1, not localhost: where localhost resolves to ::1 first (as
// on GitHub's runners), wrangler dev would see the client as ::1, while the Python API, which
// listens on IPv4 only, records 127.0.0.1 in the login history the goldens pin.
export const BASE_URL = (process.env.CONTRACT_BASE_URL ?? (TARGET === "hono" ? "http://127.0.0.1:8787" : "http://localhost:8000")).replace(/\/$/, "");

/**
 * The database both APIs use. The suite empties it before each file, so it has its own variable
 * (not DATABASE_URL, which api/db's migrations read) and src/guard.ts refuses anything but a
 * local database named "contract".
 */
export const DATABASE_URL = process.env.CONTRACT_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/contract";

/** Mailpit's HTTP API, where the Python API's SMTP mail lands. */
export const MAILPIT_URL = (process.env.MAILPIT_URL ?? "http://localhost:8025").replace(/\/$/, "");
