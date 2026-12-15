import { describe, expect, it } from "vitest";
import { parseUserAgent } from "../src/auth/routes";
import { validateEmail } from "../src/email-address";
import { decodeJwt, encodeJwt, JwtError, JwtExpiredError } from "../src/security/jwt";
import { hashString, PasswordTooLongError, verifyHash } from "../src/security/hashing";

// The expected values were computed by the Python API's own code (AuthUseCase._parse_user_agent,
// and pydantic's EmailStr over email-validator 2.3.0), so these check the port, not a reading of it.

const USER_AGENTS: [string | null, (string | null)[]][] = [
  ["Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1", ["Safari","iOS","mobile"]],
  ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 Edg/120.0", ["Microsoft Edge","Windows","desktop"]],
  ["Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36", ["Google Chrome","Android","mobile"]],
  ["Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1", ["Safari","iOS","tablet"]],
  ["Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0", ["Mozilla Firefox","Linux","desktop"]],
  ["node", [null,null,"desktop"]],
  [null, [null,null,null]],
];

describe("parseUserAgent", () => {
  it.each(USER_AGENTS)("%s", (userAgent, expected) => {
    expect(parseUserAgent(userAgent)).toEqual(expected);
  });
});

// [input, normalized address or null when refused, reason when refused]
const EMAILS: [string, string | null, string?][] = [
  ["Pat@Example.COM", "Pat@example.com"],
  ["pat@exämple.com", "pat@exämple.com"],
  ["pat@xn--exmple-cua.com", "pat@exämple.com"],
  ["Pat Doe <pat@example.com>", "pat@example.com"],
  ["pat@localhost", null, "The part after the @-sign is not valid. It should have a period."],
  ["pat@example.local", null, "The part after the @-sign is a special-use or reserved name that cannot be used with email."],
  ["pat..x@example.com", null, "An email address cannot have two periods in a row."],
  ["pat@-bad.com", null, "An email address cannot have a hyphen immediately after the @-sign."],
  ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa@example.com", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa@example.com"],
  ["pat@example", null, "The part after the @-sign is not valid. It should have a period."],
  ["pat@[127.0.0.1]", null, "A bracketed IP address after the @-sign is not allowed here."],
  ["\"pat\"@example.com", null, "Quoting the part before the @-sign is not allowed here."],
  ["pat@example.com.", null, "An email address cannot end with a period."],
  ["ünï@example.com", "ünï@example.com"],
];

describe("validateEmail", () => {
  it.each(EMAILS)("%s", (input, normalized, reason) => {
    const check = validateEmail(input);
    if (normalized === null) expect(check).toEqual({ ok: false, reason });
    else expect(check).toMatchObject({ ok: true, email: normalized });
  });
});

describe("JWT", () => {
  const SECRET = "test-secret";
  const now = Math.floor(Date.now() / 1000);

  it("round-trips claims", async () => {
    const token = await encodeJwt({ sub: "u", exp: now + 60, iat: now }, SECRET);
    await expect(decodeJwt(token, SECRET)).resolves.toMatchObject({ sub: "u" });
  });

  it("checks the signature before the expiry, as PyJWT does", async () => {
    const expired = await encodeJwt({ sub: "u", exp: now - 60, iat: now - 120 }, SECRET);
    await expect(decodeJwt(expired, "other-secret")).rejects.toSatisfy((e) => e instanceof JwtError && !(e instanceof JwtExpiredError));
    await expect(decodeJwt(expired, SECRET)).rejects.toBeInstanceOf(JwtExpiredError);
  });

  it("refuses a token issued in the future", async () => {
    const future = await encodeJwt({ sub: "u", exp: now + 600, iat: now + 300 }, SECRET);
    await expect(decodeJwt(future, SECRET)).rejects.toSatisfy((e) => e instanceof JwtError && !(e instanceof JwtExpiredError));
  });

  it("refuses malformed tokens", async () => {
    for (const token of ["", "a.b", "not-a-jwt", "a.b.c"]) await expect(decodeJwt(token, SECRET)).rejects.toBeInstanceOf(JwtError);
  });
});

describe("password hashing", () => {
  it("verifies what it hashed", async () => {
    const hash = await hashString("Password123!");
    await expect(verifyHash("Password123!", hash)).resolves.toBe(true);
    await expect(verifyHash("Password124!", hash)).resolves.toBe(false);
  });

  it("refuses passwords over bcrypt's 72 bytes, as Python does", async () => {
    await expect(hashString("é".repeat(37))).rejects.toBeInstanceOf(PasswordTooLongError);
    await expect(hashString("a".repeat(72))).resolves.toMatch(/^\$2[aby]\$12\$/);
  });
});
