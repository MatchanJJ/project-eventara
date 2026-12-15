// The suite empties a database and a Redis before each file, and scripts/database.sh drops and
// recreates the database. Those resets run only on a local database named "contract" and a
// local Redis, so a URL exported for something else (a Supabase URL for migrations, say) is
// refused instead of wiped. Set CONTRACT_ALLOW_REMOTE_RESET=1 to reset another target on purpose.

export const OVERRIDE = "CONTRACT_ALLOW_REMOTE_RESET";
export const CONTRACT_DATABASE = "contract";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

type Env = Record<string, string | undefined>;

/** Why the suite must not reset this database, or null when it may. */
export function databaseRefusal(url: string, env: Env = process.env): string | null {
  if (env[OVERRIDE] === "1") return null;
  const parsed = new URL(url);
  const name = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  if (!LOCAL_HOSTS.has(parsed.hostname) || parsed.searchParams.has("host")) {
    return `host ${parsed.hostname || "(none)"} is not localhost, 127.0.0.1 or ::1`;
  }
  if (name !== CONTRACT_DATABASE) return `database ${name || "(none)"} is not named "${CONTRACT_DATABASE}"`;
  return null;
}

/** Why the suite must not reset a service at this URL (a Redis, or wrangler dev's Durable Objects), or null when it may. */
export function localRefusal(url: string, env: Env = process.env): string | null {
  if (env[OVERRIDE] === "1") return null;
  const { hostname } = new URL(url);
  return LOCAL_HOSTS.has(hostname) ? null : `host ${hostname || "(none)"} is not localhost, 127.0.0.1 or ::1`;
}

/** Why the suite must not flush this Redis, or null when it may. */
export const redisRefusal = localRefusal;

export function assertResettable(what: "database" | "Redis" | "Durable Objects", refusal: string | null) {
  if (refusal) {
    throw new Error(`Refusing to reset the ${what}: ${refusal}. Set ${OVERRIDE}=1 to reset it anyway.`);
  }
}
