import { isDebug } from "../config";
import { decodeJwt, encodeJwt, JwtExpiredError, type Claims } from "./jwt";

// server/app/core/security/token_service.py: the API's five kinds of token. Access and refresh
// tokens each have a secret; verification, login (otp) and password reset tokens share one.

export const ACCESS_TOKEN_SECONDS = 3 * 60 * 60;
export const REFRESH_TOKEN_SECONDS = 7 * 24 * 60 * 60;
const VERIFICATION_TOKEN_SECONDS = 24 * 60 * 60;
const PASSWORD_RESET_TOKEN_SECONDS = 60 * 60;
/** OTP_TTL_MINUTES in core/security/constants.py (the mail says 10 minutes). */
export const OTP_TTL_SECONDS = 11 * 60;

export type TokenType = "access" | "refresh" | "verification" | "otp" | "password_reset";

/** The ValueError token_service raises; its message decides the status the routes answer. */
export class TokenError extends Error {}

const SECRET: Record<TokenType, keyof Env> = {
  access: "JWT_ACCESS_TOKEN_SECRET",
  refresh: "JWT_REFRESH_TOKEN_SECRET",
  verification: "JWT_VERIFICATION_TOKEN_SECRET",
  otp: "JWT_VERIFICATION_TOKEN_SECRET",
  password_reset: "JWT_VERIFICATION_TOKEN_SECRET",
};

const secretOf = (env: Env, type: TokenType) => String(env[SECRET[type]]);

/** Signs claims of `type` with iat now and exp `seconds` later, after the other claims. */
export function signToken(env: Env, type: TokenType, claims: Claims, seconds: number, after: Claims = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return encodeJwt({ ...claims, type, jti: crypto.randomUUID(), iat: now, exp: now + seconds, ...after }, secretOf(env, type));
}

/** token_service._decode: the claims of a valid token of `type`, or a TokenError. */
export async function verifyToken(env: Env, token: string, type: TokenType): Promise<Claims & { sub: string }> {
  let claims: Claims;
  try {
    claims = await decodeJwt(token, secretOf(env, type));
  } catch (err) {
    if (err instanceof JwtExpiredError) throw new TokenError("Token has expired");
    throw new TokenError(isDebug(env) ? `Invalid token: ${(err as Error).message}` : "Invalid token");
  }
  if (claims.type !== type) {
    throw new TokenError(isDebug(env) ? `Expected ${type} token, got ${claims.type === undefined ? "None" : `'${String(claims.type)}'`}` : "Invalid token type");
  }
  if (typeof claims.sub !== "string") throw new TokenError("Invalid token");
  return claims as Claims & { sub: string };
}

/** An email-bound token: verification, otp or password_reset. */
export const emailToken = (env: Env, type: "verification" | "otp" | "password_reset", userId: string, email: string) =>
  signToken(env, type, { sub: userId, email }, type === "verification" ? VERIFICATION_TOKEN_SECONDS : type === "otp" ? OTP_TTL_SECONDS : PASSWORD_RESET_TOKEN_SECONDS);
