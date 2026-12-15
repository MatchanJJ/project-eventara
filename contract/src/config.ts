// Which API the suite talks to, and the local services around it.

export type Target = "python" | "hono";

export const TARGET: Target = process.env.CONTRACT_TARGET === "hono" ? "hono" : "python";

export const BASE_URL = (process.env.CONTRACT_BASE_URL ?? (TARGET === "hono" ? "http://localhost:8787" : "http://localhost:8000")).replace(/\/$/, "");

/**
 * The database both APIs use. The suite empties it before each file, so it has its own variable
 * (not DATABASE_URL, which api/db's migrations read) and src/guard.ts refuses anything but a
 * local database named "contract".
 */
export const DATABASE_URL = process.env.CONTRACT_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/contract";

/** Mailpit's HTTP API, where the Python API's SMTP mail lands. */
export const MAILPIT_URL = (process.env.MAILPIT_URL ?? "http://localhost:8025").replace(/\/$/, "");
