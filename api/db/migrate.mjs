#!/usr/bin/env node
// Apply db/migrations/NNNN_name.sql in order, each once, then (with --seed) the idempotent
// db/seeds/*.sql. Applied migrations are recorded in schema_migrations with a checksum,
// so a migration edited after it was applied is an error rather than silently skipped.
//
//   node db/migrate.mjs [--seed]
//
// DATABASE_URL picks the database; the default is the Docker Postgres from docker-compose.yml.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import postgres from "postgres";

const LOCAL = "postgres://postgres:postgres@localhost:5432/eventara";
const MIGRATIONS = new URL("./migrations/", import.meta.url);
const SEEDS = new URL("./seeds/", import.meta.url);
const MIGRATION_FILE = /^(\d{4})_[a-z0-9_]+\.sql$/;
// Any constant works; it keeps two runs from applying the same migration at once.
const LOCK_ID = 727_400_001;

/** @param {URL} dir */
const sqlFiles = (dir) => readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();

/** @param {string} text */
const checksum = (text) => createHash("sha256").update(text).digest("hex");

/** The migration files in order, checked for names and duplicate numbers. */
export function migrationFiles(dir = MIGRATIONS) {
  const files = sqlFiles(dir);
  const seen = new Map();
  for (const name of files) {
    const match = MIGRATION_FILE.exec(name);
    if (!match) throw new Error(`${name}: migration files are named NNNN_snake_case.sql`);
    if (seen.has(match[1])) throw new Error(`${name} and ${seen.get(match[1])} share the number ${match[1]}`);
    seen.set(match[1], name);
  }
  return files.map((name) => ({ name, text: readFileSync(new URL(name, dir), "utf8") }));
}

/**
 * @param {import("postgres").Sql} sql
 * @param {{ seed?: boolean, log?: (line: string) => void }} [options]
 */
export async function migrate(sql, { seed = false, log = console.log } = {}) {
  await sql`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`;

  const files = migrationFiles();
  const onDisk = new Set(files.map((f) => f.name));
  const unknown = (await sql`SELECT name FROM schema_migrations ORDER BY name`).map((r) => r.name).filter((n) => !onDisk.has(n));
  if (unknown.length) throw new Error(`The database has migrations this checkout lacks: ${unknown.join(", ")}`);

  let applied = 0;
  for (const { name, text } of files) {
    const sum = checksum(text);
    const done = await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(${LOCK_ID})`;
      const [row] = await tx`SELECT checksum FROM schema_migrations WHERE name = ${name}`;
      if (row) {
        if (row.checksum !== sum) throw new Error(`${name} changed after it was applied; add a new migration instead`);
        return false;
      }
      await tx.unsafe(text).catch((err) => {
        throw new Error(`${name}: ${err.message}`, { cause: err });
      });
      await tx`INSERT INTO schema_migrations (name, checksum) VALUES (${name}, ${sum})`;
      return true;
    });
    if (done) {
      applied++;
      log(`applied ${name}`);
    }
  }
  if (!applied) log("migrations up to date");

  if (seed) {
    for (const name of sqlFiles(SEEDS)) {
      await sql.begin((tx) => tx.unsafe(readFileSync(new URL(name, SEEDS), "utf8")));
      log(`seeded ${name}`);
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const sql = postgres(process.env.DATABASE_URL ?? LOCAL, { max: 1, onnotice: () => {} });
  try {
    await migrate(sql, { seed: process.argv.includes("--seed") });
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  } finally {
    await sql.end();
  }
}
