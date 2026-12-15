import postgres from "postgres";

/**
 * One postgres.js client per request, as Hyperdrive recommends: Hyperdrive keeps the pooled
 * connections, so opening a client is cheap. The request middleware in app.ts opens it and
 * closes it with waitUntil once the response is sent.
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
 * SQL for a timestamp column as text the way pydantic prints the Python value: ISO 8601 in UTC,
 * six digits of microseconds only when they are not zero, and "Z" only for timestamptz columns
 * (asyncpg returns those as UTC datetimes; plain timestamp columns come back naive). Read
 * timestamps through this, not through a JS Date, which keeps milliseconds only.
 */
export function isoText(column: string, aware: boolean): string {
  const local = aware ? `(${column}) AT TIME ZONE 'UTC'` : `(${column})`;
  const text = `regexp_replace(to_char(${local}, 'YYYY-MM-DD"T"HH24:MI:SS.US'), '\\.000000$', '')`;
  return aware ? `(${text} || 'Z')` : text;
}

/** The current time for a naive UTC column, as the Python API's datetime.now(UTC).replace(tzinfo=None). */
export const NOW_NAIVE = "(now() AT TIME ZONE 'UTC')";
