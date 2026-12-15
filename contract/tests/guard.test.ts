import { describe, expect, it } from "vitest";
import { databaseRefusal, OVERRIDE, redisRefusal } from "../src/guard.ts";

// No API needed: these pin which targets the suite's resets refuse.

describe("reset guard", () => {
  const none = {};

  it("allows a local database named contract", () => {
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
      expect(databaseRefusal(`postgres://postgres:postgres@${host}:5432/contract`, none)).toBeNull();
    }
  });

  it("refuses a remote database, another database name or a socket host", () => {
    expect(databaseRefusal("postgres://u:p@db.abc.supabase.co:5432/contract", none)).toMatch(/host db\.abc\.supabase\.co/);
    expect(databaseRefusal("postgres://u:p@localhost:5432/postgres", none)).toMatch(/database postgres/);
    expect(databaseRefusal("postgres://u:p@localhost:5432/eventara", none)).toMatch(/database eventara/);
    expect(databaseRefusal("postgres://u:p@localhost:5432/contract?host=/var/run/postgresql", none)).toMatch(/host/);
  });

  it("allows only a local Redis", () => {
    expect(redisRefusal("redis://localhost:6380", none)).toBeNull();
    expect(redisRefusal("redis://default:secret@cache.example.com:6379", none)).toMatch(/host cache\.example\.com/);
  });

  it("allows anything with the override set", () => {
    const env = { [OVERRIDE]: "1" };
    expect(databaseRefusal("postgres://u:p@db.abc.supabase.co:5432/postgres", env)).toBeNull();
    expect(redisRefusal("redis://cache.example.com:6379", env)).toBeNull();
  });
});
