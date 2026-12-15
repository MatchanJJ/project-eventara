import type { Context } from "hono";
import type { AppEnv } from "../app";
import { isDebug } from "../config";
import type { Sql } from "../db";
import { constantTimeEqual, sha256Hex } from "../security/hashing";
import { ACCESS_TOKEN_SECONDS, REFRESH_TOKEN_SECONDS, signToken, TokenError, verifyToken } from "../security/tokens";
import { activeRoleName, profileOf, publicUrl, type ProfileRow, type UserRow } from "../users/queries";

// Access and refresh tokens (token_service.py) and the cookies the auth routes set.

/** create_access_token: identity claims, the active role, and the profile once onboarded. */
export async function accessTokenFor(env: Env, sql: Sql, user: Pick<UserRow, "id" | "email" | "onboarding_completed">, profile?: ProfileRow): Promise<string> {
  const role = await activeRoleName(sql, user.id);
  if (!profile && user.onboarding_completed) profile = await profileOf(sql, user.id);
  const extra: Record<string, unknown> = {};
  if (role) extra.role = role;
  if (profile) {
    Object.assign(extra, {
      alias: profile.alias,
      first_name: profile.first_name,
      last_name: profile.last_name,
      age_group: profile.age_group,
      gender: profile.gender,
      education_level: profile.education_level,
      occupation: profile.occupation,
      bio: profile.bio,
      image: publicUrl(env, profile.image_file_id),
    });
  }
  return signToken(env, "access", { sub: user.id, email: user.email, done_onboarding: user.onboarding_completed || Boolean(profile) }, ACCESS_TOKEN_SECONDS, extra);
}

/** create_refresh_token: a token whose jti is the refresh_tokens row that stores its hash. */
export async function refreshTokenFor(env: Env, sql: Sql, userId: string): Promise<string> {
  const id = crypto.randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const exp = now + REFRESH_TOKEN_SECONDS;
  const token = await signToken(env, "refresh", { sub: userId }, REFRESH_TOKEN_SECONDS, { jti: id, iat: now, exp });
  await sql`
    INSERT INTO refresh_tokens (id, user_id, token_hash, is_active, expires_at, created_at, updated_at)
    VALUES (${id}, ${userId}, ${await sha256Hex(token)}, true, to_timestamp(${exp}) AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC', now())`;
  return token;
}

/** verify_refresh_token: the claims and stored row of an active refresh token, or a TokenError. */
export async function verifyRefreshToken(env: Env, sql: Sql, token: string): Promise<{ sub: string; tokenId: string }> {
  const claims = await verifyToken(env, token, "refresh");
  const tokenId = String(claims.jti);
  if (!/^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(tokenId)) throw new TokenError("badly formed hexadecimal UUID string");
  const [row] = await sql<{ token_hash: string }[]>`SELECT token_hash FROM refresh_tokens WHERE id = ${tokenId} AND is_active IS true`;
  if (!row) throw new TokenError("Invalid refresh token or has been revoked");
  if (!constantTimeEqual(await sha256Hex(token), row.token_hash)) throw new TokenError("Invalid refresh token");
  return { sub: claims.sub, tokenId };
}

/** RefreshTokenRepository.revoke: true only for the request that revoked it. */
export async function revokeRefreshToken(sql: Sql, tokenId: string): Promise<boolean> {
  const rows = await sql`
    UPDATE refresh_tokens SET is_active = false, revoked_at = now() AT TIME ZONE 'UTC', updated_at = now()
    WHERE id = ${tokenId} AND is_active IS true RETURNING id`;
  return rows.length > 0;
}

export async function revokeAllRefreshTokens(sql: Sql, userId: string): Promise<void> {
  await sql`
    UPDATE refresh_tokens SET is_active = false, revoked_at = now() AT TIME ZONE 'UTC', updated_at = now()
    WHERE user_id = ${userId} AND is_active IS true`;
}

/** auth_route._set_auth_cookies, written as Starlette's Response.set_cookie writes it. */
export function setAuthCookies(c: Context<AppEnv>, access: string, refresh: string) {
  const secure = isDebug(c.env) ? "" : "; Secure";
  c.header("Set-Cookie", `access_token=${access}; HttpOnly; Max-Age=${ACCESS_TOKEN_SECONDS}; Path=/; SameSite=lax${secure}`, { append: true });
  c.header("Set-Cookie", `refresh_token=${refresh}; HttpOnly; Max-Age=${REFRESH_TOKEN_SECONDS}; Path=/; SameSite=lax${secure}`, { append: true });
}

/** Response.delete_cookie: an empty quoted value that expired now. */
export function clearAuthCookies(c: Context<AppEnv>) {
  const now = new Date().toUTCString();
  for (const name of ["access_token", "refresh_token"]) {
    c.header("Set-Cookie", `${name}=""; expires=${now}; Max-Age=0; Path=/; SameSite=lax`, { append: true });
  }
}
