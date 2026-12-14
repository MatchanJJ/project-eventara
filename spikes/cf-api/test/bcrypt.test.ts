import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import vectors from "../contract/bcrypt_vectors.json";
import { DEFAULT_COST, hashString, PasswordTooLongError, verifyHash } from "../src/hashing";

describe("bcryptjs on Workers", () => {
  it("verifies every hash made by the Python API (bcrypt 5, cost 12)", async () => {
    for (const v of vectors.vectors) {
      expect(await verifyHash(v.password, v.hash), v.password).toBe(true);
      const wrong = `${v.password.slice(0, -1)}${v.password.endsWith("?") ? "!" : "?"}`;
      expect(await verifyHash(wrong, v.hash), wrong).toBe(false);
    }
  });

  it("uses the same default cost as the Python API", () => {
    expect(DEFAULT_COST).toBe(vectors.default_cost);
  });

  it("makes $2b$ hashes at the requested cost", async () => {
    const hash = await hashString("pw", 4);
    expect(hash).toMatch(/^\$2b\$04\$/);
    expect(await verifyHash("pw", hash)).toBe(true);
  });

  it("refuses passwords over 72 bytes, as bcrypt 5 does", async () => {
    expect(vectors.over_72_bytes).toMatch(/^ValueError/);
    await expect(hashString("x".repeat(73), 4)).rejects.toBeInstanceOf(PasswordTooLongError);
    // 72 bytes of multi-byte characters is the limit too, not 72 characters.
    await expect(hashString("é".repeat(37), 4)).rejects.toBeInstanceOf(PasswordTooLongError);
  });

  it("hashes through the route", async () => {
    const res = await exports.default.fetch("http://spike.test/spike/bcrypt/hash", {
      method: "POST",
      body: JSON.stringify({ password: "pw", cost: 4 }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { hash: string }).hash).toMatch(/^\$2b\$04\$/);
  });
});
