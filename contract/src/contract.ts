import { afterAll, beforeAll, expect } from "vitest";
import { resetDatabase, sql } from "./db.ts";
import type { Reply } from "./http.ts";
import { Normalizer } from "./normalize.ts";
import { resetTargetState } from "./state.ts";

/**
 * Compares a reply (or any value) with golden/<module>/<name>.json. The golden files are
 * recorded from the Python API with `npm run record`; every other run, against either API,
 * must reproduce them exactly.
 */
export async function expectContract(module: string, name: string, value: Reply | unknown) {
  const normalized = new Normalizer().value(value);
  await expect(`${JSON.stringify(normalized, null, 2)}\n`).toMatchFileSnapshot(`../golden/${module}/${name}.json`);
}

/** Resets the database to the fixtures, and the API's own state, before the file's tests run. */
export function useDatabase() {
  beforeAll(async () => {
    await resetDatabase();
    await resetTargetState();
  });
  afterAll(() => sql.end());
}
