import { readFileSync } from "node:fs";
import postgres from "postgres";
import { DATABASE_URL } from "./config.ts";
import { insertFixtures } from "./fixtures.ts";
import { assertResettable, databaseRefusal } from "./guard.ts";

// The schema comes from api/db (npm run db:setup there). Each contract file starts from the
// same state: every table emptied, the RBAC seed applied again, then the fixtures.

const RBAC_SEED = readFileSync(new URL("../../api/db/seeds/rbac.sql", import.meta.url), "utf8");

export const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => {} });

export async function resetDatabase() {
  assertResettable("database", databaseRefusal(DATABASE_URL));
  const tables = await sql<{ name: string }[]>`
    SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations'`;
  if (tables.length === 0) throw new Error(`No tables in the contract database: run scripts/database.sh first`);
  await sql.begin(async (tx) => {
    await tx.unsafe(`TRUNCATE ${tables.map((t) => `"${t.name}"`).join(", ")} CASCADE`);
    await tx.unsafe(RBAC_SEED);
    await insertFixtures(tx);
  });
}
