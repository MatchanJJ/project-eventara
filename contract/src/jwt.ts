import { createHmac } from "node:crypto";

// For expired-token contracts: take a token the API issued, move its exp into the past and
// sign it again. This assumes only an HS256 JWT with an exp claim, signed with the secret
// both APIs read from api/.dev.vars.example, not any other claim the API puts in it.

export const SECRETS = {
  access: process.env.JWT_ACCESS_TOKEN_SECRET ?? "change-me",
  refresh: process.env.JWT_REFRESH_TOKEN_SECRET ?? "change-me",
  /** Signs email verification, login OTP and password reset tokens. */
  verification: process.env.JWT_VERIFICATION_TOKEN_SECRET ?? "change-me",
};

const b64 = (value: string | Buffer) => Buffer.from(value).toString("base64url");

export function claimsOf(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8"));
}

export function resign(token: string, secret: string, change: (claims: Record<string, unknown>) => Record<string, unknown>) {
  const [header] = token.split(".");
  const payload = b64(JSON.stringify(change(claimsOf(token))));
  const signature = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}

/** The same token, expired an hour ago. */
export const expired = (token: string, secret: string) =>
  resign(token, secret, (claims) => ({ ...claims, iat: Math.floor(Date.now() / 1000) - 7200, exp: Math.floor(Date.now() / 1000) - 3600 }));

/** The same claims, signed with a key the API does not hold. */
export const forged = (token: string) => resign(token, "not-the-secret", (claims) => claims);
