import { env } from "cloudflare:test";
import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";

// The database behind HYPERDRIVE, after `npm run db:setup`, as the Worker will see it.

const migrations = import.meta.glob<string>("../db/migrations/*.sql", { query: "?raw", import: "default", eager: true });
const files = Object.entries(migrations)
  .map(([path, text]) => ({ name: path.slice(path.lastIndexOf("/") + 1), text }))
  .sort((a, b) => a.name.localeCompare(b.name));

const sql = postgres(env.HYPERDRIVE.connectionString, { max: 1, fetch_types: false });
afterAll(() => sql.end());

async function sha256(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

describe("migrations", () => {
  it("every migration in db/migrations is applied, unchanged", async () => {
    const rows = await sql<{ name: string; checksum: string }[]>`SELECT name, checksum FROM schema_migrations ORDER BY name`;
    const expected = await Promise.all(files.map(async ({ name, text }) => ({ name, checksum: await sha256(text) })));
    expect(rows.map((r) => ({ ...r }))).toEqual(expected);
  });

  it("creates every table in the baseline", async () => {
    const baseline = files.find((f) => f.name === "0000_baseline.sql")!.text;
    const expected = [...baseline.matchAll(/^CREATE TABLE (\w+) \(/gm)].map((m) => m[1]).sort();
    expect(expected.length).toBe(25);
    const rows = await sql<{ tablename: string }[]>`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations' ORDER BY tablename`;
    expect(rows.map((r) => r.tablename)).toEqual(expected);
  });

  it("stores enums by member name, as SQLAlchemy does", async () => {
    const [row] = await sql<{ labels: string[] }[]>`
      SELECT array_agg(e.enumlabel ORDER BY e.enumsortorder) AS labels
      FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid WHERE t.typname = 'role_action'`;
    expect(row!.labels).toEqual(["CREATE", "READ", "UPDATE", "DELETE"]);
  });

  it("has row level security on every table in public, so the Supabase Data API exposes none", async () => {
    const rows = await sql<{ tablename: string }[]>`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND NOT rowsecurity ORDER BY tablename`;
    expect(rows.map((r) => r.tablename)).toEqual([]);
  });
});

describe("RBAC seed", () => {
  it("has the features, roles and permissions of server/seeds/rbac_user_management.py", async () => {
    const [counts] = await sql<{ features: number; roles: number; permissions: number }[]>`
      SELECT (SELECT count(*)::int FROM features) AS features,
             (SELECT count(*)::int FROM roles) AS roles,
             (SELECT count(*)::int FROM role_permissions) AS permissions`;
    expect({ ...counts }).toEqual({ features: 18, roles: 5, permissions: 97 });
  });

  it("gives the default role what a participant needs", async () => {
    const rows = await sql<{ feature: string; action: string; effect: string }[]>`
      SELECT f.slug AS feature, p.action::text AS action, p.effect::text AS effect
      FROM role_permissions p JOIN roles r ON r.id = p.role_id JOIN features f ON f.id = p.feature_id
      WHERE r.is_default
      ORDER BY f.slug, p.action`;
    expect(rows.map((r) => ({ ...r }))).toEqual([
      { feature: "event-feedback", action: "CREATE", effect: "ALLOW" },
      { feature: "event-participants", action: "CREATE", effect: "ALLOW" },
      { feature: "event-participants", action: "DELETE", effect: "ALLOW" },
      { feature: "events", action: "READ", effect: "ALLOW" },
    ]);
  });
});
