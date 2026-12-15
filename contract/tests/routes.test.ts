import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TARGET } from "../src/config.ts";
import { expectContract, useDatabase } from "../src/contract.ts";
import { MISSING_ID } from "../src/fixtures.ts";
import { call, type CallOptions } from "../src/http.ts";
import { runs } from "../src/ported.ts";
import { sessionOf } from "../src/session.ts";

// Every route the Python API serves, and what each secured one answers to a caller who is
// not signed in. The inventory is recorded from the Python API's OpenAPI document; the
// Worker serves none, so against it the sweeps read the committed inventory instead.

type Route = { method: string; path: string; secured: boolean };

const INVENTORY = new URL("../golden/routes/inventory.json", import.meta.url);
const routes: Route[] = existsSync(INVENTORY) ? JSON.parse(readFileSync(INVENTORY, "utf8")) : [];

/** A route's module: the first segment of its path ("/events/{id}" → "events"). */
const moduleOf = (route: Route) => route.path.split("/")[1] || "core";

/** The path with every parameter filled with an id no fixture uses. */
const concrete = (route: Route) => route.path.replace(/\{[^}]+\}/g, MISSING_ID);

const modules = [...new Set(routes.filter((r) => r.secured).map(moduleOf))].sort();

useDatabase();

describe.runIf(TARGET === "python")("inventory", () => {
  it("lists every route in the OpenAPI document", async () => {
    const { body } = await call("GET", "/openapi.json");
    const paths = (body as { paths: Record<string, Record<string, { security?: unknown[] }>> }).paths;
    const listed: Route[] = Object.entries(paths)
      .flatMap(([path, ops]) => Object.entries(ops).map(([method, op]) => ({ method: method.toUpperCase(), path, secured: Boolean(op.security?.length) })))
      .sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
    await expectContract("routes", "inventory", listed);
  });
});

describe("authentication on secured routes", () => {
  it("has routes to check", () => {
    expect(routes.length, "record golden/routes/inventory.json first (npm run record)").toBeGreaterThan(100);
  });

  for (const module of modules) {
    const secured = routes.filter((r) => r.secured && moduleOf(r) === module);

    describe.runIf(runs(module))(module, () => {
      const sweep = async (options: CallOptions) =>
        Object.fromEntries(
          await Promise.all(
            secured.map(async (route) => {
              const { status, body, headers } = await call(route.method, concrete(route), options);
              return [`${route.method} ${route.path}`, { status, body, wwwAuthenticate: headers["www-authenticate"] ?? null }];
            }),
          ),
        );

      it("without a token", async () => {
        await expectContract(module, "auth-no-token", await sweep({}));
      });

      it("with a malformed token", async () => {
        await expectContract(module, "auth-malformed-token", await sweep({ token: "not-a-jwt" }));
      });

      it("with a refresh token in place of an access token", async () => {
        const { refresh } = await sessionOf("participant");
        await expectContract(module, "auth-refresh-token", await sweep({ token: refresh }));
      });
    });
  }
});
