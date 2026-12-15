import postgres from "postgres";

/**
 * One postgres.js client per request, as Hyperdrive recommends: Hyperdrive
 * keeps the pooled connections to Supabase, so opening a client here is cheap.
 * Close it with `ctx.waitUntil(sql.end())` once the response is built.
 */
export function createSql(env: Env) {
  return postgres(env.HYPERDRIVE.connectionString, {
    // A Worker isolate serves many requests; keep a handful of connections at most.
    max: 5,
    // Skips the startup query that looks up array and custom types: one round trip less.
    fetch_types: false,
  });
}

export type Sql = ReturnType<typeof createSql>;

/**
 * Pydantic prints a UTC datetime as `2027-03-01T09:00:00Z`, with six digits of
 * microseconds only when they are non-zero. A JS Date keeps milliseconds only,
 * so timestamps are read as text (`to_json(ts at time zone 'UTC')`, e.g.
 * `2027-03-01T09:03:00.0015`) and formatted here, never through Date.
 */
export function pydanticUtc(text: string): string {
  const [whole, fraction] = text.split(".");
  return fraction ? `${whole}.${fraction.padEnd(6, "0")}Z` : `${whole}Z`;
}
