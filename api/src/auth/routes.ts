import { type Context, Hono } from "hono";
import type { AppEnv } from "../app";
import { audit, clientIp } from "../audit";
import { isDebug } from "../config";
import { NOW_NAIVE } from "../db";
import { ApiError } from "../http";
import { emailVerifiedHtml, otpEmailHtml, resetPasswordEmailHtml, verificationEmailHtml } from "../mail/auth-templates";
import { sendLater } from "../mail/mailer";
import { constantTimeEqual, generateOtp, hashString, sha256Hex, verifyHash } from "../security/hashing";
import { emailToken, OTP_TTL_SECONDS, TokenError, verifyToken } from "../security/tokens";
import { isInactive, securityOf, userByEmail, userById, type UserRow } from "../users/queries";
import { body, bool, email, str } from "../validation";
import { accessTokenFor, clearAuthCookies, refreshTokenFor, revokeRefreshToken, setAuthCookies, verifyRefreshToken } from "./session";

// controller/api/auth_route.py and application/use_cases/auth_usecase.py: registration, email
// verification, the two-step login (password, then a mailed code), token refresh, logout and
// password reset. Statuses, messages and the order of the checks follow the Python API.

export const authRoutes = new Hono<AppEnv>();

const MESSAGES = {
  invalidCredentials: "Invalid email or password",
  inactive: "Account is inactive or has been deleted",
  graceExpired: "Account deletion grace period has expired and the account is awaiting final deletion",
  locked: "Account is temporarily locked due to too many failed login attempts",
  emailNotVerified: "Email must be verified before completing onboarding",
  userNotFound: "User not found",
  emailAlreadyVerified: "Email is already verified",
  invalidOtp: "Invalid or expired verification code",
  tokenExpired: "Token has expired",
  invalidToken: "Invalid or malformed token",
};

const MAX_FAILED_LOGIN_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 15;
const LOGIN_IP_LIMIT = { max: 300, windowSeconds: 60 };
const LOGIN_ACCOUNT_LIMIT = { max: 10, windowSeconds: 60 };
const PASSWORD_RESET_TTL_SECONDS = 3600;

/** A token the use case could not accept, as TokenExpiredError (401) or InvalidTokenError (400). */
class TokenRefused extends Error {
  constructor(
    readonly expired: boolean,
    message: string,
  ) {
    super(message);
  }
}

/** auth_usecase's mapping of token_service's ValueError: "expired" in it means expired. */
function refuseToken(err: unknown): never {
  if (!(err instanceof TokenError)) throw err;
  if (err.message.toLowerCase().includes("expired")) throw new TokenRefused(true, MESSAGES.tokenExpired);
  throw new TokenRefused(false, err.message || MESSAGES.invalidToken);
}

const decode = (env: Env, token: string, type: "verification" | "otp" | "password_reset") => verifyToken(env, token, type).catch(refuseToken);

/** The route's answer to a refused token: 401 when expired, else `invalidStatus`. */
function tokenFailure(err: unknown, invalidStatus: 400 | 401): never {
  if (err instanceof TokenRefused) throw new ApiError(err.expired ? 401 : invalidStatus, err.message);
  throw err;
}

const graceExpired = (user: UserRow) => user.deletion_grace_expired;

// --- Registration and email verification ------------------------------------------------

authRoutes.post("/register", async (c) => {
  const data = await body(c, { email: email(), password: str({ min: 8 }), accepted_terms_and_privacy_policy: bool() });
  const sql = c.var.sql;
  if (await userByEmail(sql, data.email)) throw new ApiError(409, `Email '${data.email}' is already registered`);

  const userId = crypto.randomUUID();
  const passwordHash = await hashString(data.password);
  const accepted = data.accepted_terms_and_privacy_policy;
  try {
    await sql.begin(async (tx) => {
      await tx`
        INSERT INTO users (id, email, password, onboarding_completed, accepted_terms, accepted_terms_at, accepted_privacy_policy,
                           accepted_privacy_policy_at, status, created_at, updated_at)
        VALUES (${userId}, ${data.email}, ${passwordHash}, false, ${accepted}, ${accepted ? tx.unsafe(NOW_NAIVE) : null}, ${accepted},
                ${accepted ? tx.unsafe(NOW_NAIVE) : null}, 'ACTIVE', now(), now())`;
      await tx`
        INSERT INTO user_security (id, user_id, email_verified, failed_login_attempts, created_at, updated_at)
        VALUES (${crypto.randomUUID()}, ${userId}, false, 0, now(), now())`;
      await tx`
        INSERT INTO user_activity (id, user_id, login_count, created_at, updated_at)
        VALUES (${crypto.randomUUID()}, ${userId}, 0, now(), now())`;
      const [role] = await tx<{ id: string }[]>`SELECT id FROM roles WHERE name = 'participant'`;
      if (!role) throw new Error("Role 'participant' not found. Run seeds.rbac_user_management first.");
      await tx`
        INSERT INTO user_roles (id, user_id, role_id, assigned_at, created_at, updated_at)
        VALUES (${crypto.randomUUID()}, ${userId}, ${role.id}, ${tx.unsafe(NOW_NAIVE)}, now(), now())`;
    });
  } catch (err) {
    // Two registrations of one address at once: the unique index stops the second.
    if ((err as { code?: string }).code === "23505") throw new ApiError(409, `Email '${data.email}' is already registered`);
    throw err;
  }

  const token = await emailToken(c.env, "verification", userId, data.email);
  sendLater(c.env, c.executionCtx, { to: data.email, subject: "Verify your Eventara email", html: verificationEmailHtml(c.env.CORS_ORIGIN, token) });
  audit(c, {
    userId,
    action: "CREATE",
    resourceType: "user-accounts",
    resourceId: userId,
    status: "SUCCESS",
    newValues: { user_id: userId, email: data.email, status: "active" },
    context: { operation: "register" },
  });
  return c.json(
    {
      success: true,
      user_id: userId,
      email: data.email,
      message: "Registration successful. Please verify your email.",
      verification_token: isDebug(c.env) ? token : null,
    },
    201,
  );
});

authRoutes.get("/verify/:token", async (c) => {
  const sql = c.var.sql;
  try {
    const claims = await decode(c.env, c.req.param("token"), "verification");
    const user = await userById(sql, claims.sub);
    if (!user) throw new ApiError(404, MESSAGES.userNotFound);
    const updated = await sql`
      UPDATE user_security SET email_verified = true, email_verified_at = ${sql.unsafe(NOW_NAIVE)}, updated_at = now()
      WHERE user_id = ${user.id} AND email_verified IS DISTINCT FROM true RETURNING id`;
    if (updated.length === 0) throw new ApiError(409, MESSAGES.emailAlreadyVerified);
    sendLater(c.env, c.executionCtx, { to: user.email, subject: "Your Eventara email is verified", html: emailVerifiedHtml(c.env.CORS_ORIGIN, user.email) });
    const access = await accessTokenFor(c.env, sql, user);
    const refresh = await refreshTokenFor(c.env, sql, user.id);
    setAuthCookies(c, access, refresh);
    return c.json({ success: true, access_token: access, refresh_token: refresh, token_type: "bearer", message: "Email verified successfully." });
  } catch (err) {
    tokenFailure(err, 400);
  }
});

authRoutes.post("/resend-verification", async (c) => {
  const data = await body(c, { email: email() });
  const sql = c.var.sql;
  const user = await userByEmail(sql, data.email);
  if (user && !isInactive(user)) {
    const security = await securityOf(sql, user.id);
    if (!security?.email_verified) {
      const token = await emailToken(c.env, "verification", user.id, user.email);
      sendLater(c.env, c.executionCtx, { to: user.email, subject: "Verify your Eventara email", html: verificationEmailHtml(c.env.CORS_ORIGIN, token) });
    }
  }
  return c.json({ success: true, message: "If that email address is in our system and unverified, a new confirmation link has been sent." });
});

// --- Login ----------------------------------------------------------------------------------

/** Python's str(value).lower().strip() for the email in a raw login body. */
function pythonLower(value: unknown): string {
  if (value === null) return "none";
  if (typeof value === "string") return value.toLowerCase().trim();
  if (typeof value === "boolean") return value ? "true" : "false";
  return JSON.stringify(value).toLowerCase().trim();
}

/**
 * rate_limit_depends.login_rate_limit: a fixed window per client address, then one per email
 * read from the raw body, both before the body is validated.
 */
async function loginRateLimit(c: Context<AppEnv>) {
  const ip = clientIp(c) ?? "unknown";
  const byIp = await c.env.RATE_LIMITER.getByName(`login:ip:${ip}`).hit(LOGIN_IP_LIMIT.windowSeconds);
  if (byIp.count > LOGIN_IP_LIMIT.max) {
    throw new ApiError(429, `Too many login attempts from this network. Try again in ${byIp.ttl} second(s).`, { "Retry-After": String(byIp.ttl) });
  }
  let address = "";
  try {
    const raw: unknown = JSON.parse(await c.req.text());
    if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) address = pythonLower("email" in raw ? (raw as { email: unknown }).email : "");
  } catch {
    address = "";
  }
  if (!address) return;
  const byAccount = await c.env.RATE_LIMITER.getByName(`login:account:${address}`).hit(LOGIN_ACCOUNT_LIMIT.windowSeconds);
  if (byAccount.count > LOGIN_ACCOUNT_LIMIT.max) {
    throw new ApiError(429, `Too many login attempts for this account. Try again in ${byAccount.ttl} second(s).`, { "Retry-After": String(byAccount.ttl) });
  }
}

/** auth_usecase._authenticate_user, with its order of checks. */
async function authenticate(c: Context<AppEnv>, address: string, password: string): Promise<UserRow> {
  const sql = c.var.sql;
  const user = await userByEmail(sql, address);
  if (!user) throw new ApiError(401, MESSAGES.invalidCredentials);
  if (isInactive(user)) throw new ApiError(403, MESSAGES.inactive);
  if (graceExpired(user)) throw new ApiError(403, MESSAGES.graceExpired);
  const security = await securityOf(sql, user.id);
  if (security?.locked) throw new ApiError(423, MESSAGES.locked);
  if (!(await verifyHash(password, user.password))) {
    // One atomic update: count the failure, and lock when the count first reaches the limit.
    await sql`
      UPDATE user_security SET
        failed_login_attempts = failed_login_attempts + 1,
        locked_until = CASE WHEN failed_login_attempts + 1 >= ${MAX_FAILED_LOGIN_ATTEMPTS}
                            THEN ${sql.unsafe(NOW_NAIVE)} + interval '${sql.unsafe(String(LOCKOUT_MINUTES))} minutes'
                            ELSE locked_until END,
        updated_at = now()
      WHERE user_id = ${user.id}`;
    throw new ApiError(401, MESSAGES.invalidCredentials);
  }
  if (!security?.email_verified) throw new ApiError(403, MESSAGES.emailNotVerified);
  return user;
}

/** OTPRepository.create_for_user: a new code replaces any code in flight. */
async function newLoginCode(env: Env, userId: string): Promise<string> {
  const code = generateOtp();
  await env.TOKEN_STORE.getByName(userId).put("otp", await sha256Hex(code), OTP_TTL_SECONDS);
  return code;
}

authRoutes.post("/login", async (c) => {
  await loginRateLimit(c);
  const data = await body(c, { email: email(), password: str() });
  const failure = (err: unknown): never => {
    if (err instanceof ApiError) {
      audit(c, { userId: null, action: "LOGIN", resourceType: "auth", resourceId: data.email, status: "FAILURE", context: { operation: "login-init" } });
    }
    throw err;
  };
  const user = await authenticate(c, data.email, data.password).catch(failure);
  const code = await newLoginCode(c.env, user.id);
  sendLater(c.env, c.executionCtx, { to: user.email, subject: "Your Eventara login code", html: otpEmailHtml(code) });
  const token = await emailToken(c.env, "otp", user.id, user.email);
  audit(c, { userId: null, action: "LOGIN", resourceType: "auth", resourceId: data.email, status: "SUCCESS", context: { operation: "login-init" } });
  return c.json({ success: true, verification_token: token, message: "OTP sent to your email.", debug_otp: isDebug(c.env) ? code : null });
});

/** auth_usecase._parse_user_agent, for the login history. */
export function parseUserAgent(userAgent: string | null): [string | null, string | null, string | null] {
  if (!userAgent) return [null, null, null];
  const ua = userAgent.toLowerCase();
  let browser: string | null = null;
  if (ua.includes("edg/")) browser = "Microsoft Edge";
  else if (ua.includes("chrome/") && !ua.includes("chromium")) browser = "Google Chrome";
  else if (ua.includes("firefox/")) browser = "Mozilla Firefox";
  else if (ua.includes("safari/") && !ua.includes("chrome/")) browser = "Safari";
  let os: string | null = null;
  if (ua.includes("windows")) os = "Windows";
  else if (ua.includes("android")) os = "Android";
  else if (/iphone|ipad|ipod/.test(ua)) os = "iOS";
  else if (ua.includes("mac os x") || ua.includes("macintosh")) os = "macOS";
  else if (ua.includes("linux")) os = "Linux";
  let device: string;
  if (ua.includes("ipad") || ua.includes("tablet")) device = "tablet";
  else if (ua.includes("mobile") || ua.includes("iphone") || ua.includes("android")) device = "mobile";
  else device = "desktop";
  return [browser, os, device];
}

authRoutes.post("/login/verify", async (c) => {
  const data = await body(c, { token: str({ min: 1 }), code: str({ min: 6, max: 6, pattern: /^\d{6}$/, patternSource: "^\\d{6}$" }) });
  const sql = c.var.sql;
  const fail = (status: 400 | 401 | 403 | 404, message: string): never => {
    audit(c, { userId: null, action: "LOGIN", resourceType: "auth", resourceId: null, status: "FAILURE", context: { operation: "login-verify" } });
    throw new ApiError(status, message);
  };
  let claims: { sub: string };
  try {
    claims = await decode(c.env, data.token, "otp");
  } catch (err) {
    if (err instanceof TokenRefused) fail(err.expired ? 401 : 400, err.message);
    throw err;
  }
  // GETDEL: the stored code is used up by any attempt, right or wrong.
  const stored = await c.env.TOKEN_STORE.getByName(claims!.sub).take("otp");
  if (stored === null || !constantTimeEqual(stored, await sha256Hex(data.code))) fail(401, MESSAGES.invalidOtp);
  const user = await userById(sql, claims!.sub);
  if (!user) return fail(404, MESSAGES.userNotFound);
  if (isInactive(user)) fail(403, MESSAGES.inactive);
  if (graceExpired(user)) fail(403, MESSAGES.graceExpired);

  await sql`UPDATE user_security SET failed_login_attempts = 0, locked_until = NULL, updated_at = now() WHERE user_id = ${user.id}`;
  const userAgent = c.req.header("user-agent") ?? null;
  const [browser, os, device] = parseUserAgent(userAgent);
  await sql`
    INSERT INTO login_history (id, user_id, ip_address, user_agent, browser, os, device_type, successful, created_at, updated_at)
    VALUES (${crypto.randomUUID()}, ${user.id}, ${clientIp(c)}, ${userAgent}, ${browser}, ${os}, ${device}, true, now(), now())`;
  await sql`
    UPDATE user_activity SET last_login_at = ${sql.unsafe(NOW_NAIVE)}, login_count = login_count + 1, updated_at = now()
    WHERE user_id = ${user.id}`;
  // A sign-in during the grace period cancels a scheduled deletion.
  await sql`
    UPDATE users SET deletion_requested_at = NULL, deletion_scheduled_for = NULL, deletion_requested_by = NULL,
                     deletion_reason = NULL, updated_at = now()
    WHERE id = ${user.id} AND deletion_requested_at IS NOT NULL AND deletion_scheduled_for IS NOT NULL
      AND deletion_scheduled_for > ${sql.unsafe(NOW_NAIVE)} AND status = 'ACTIVE'`;

  const access = await accessTokenFor(c.env, sql, user);
  const refresh = await refreshTokenFor(c.env, sql, user.id);
  audit(c, { userId: user.id, action: "LOGIN", resourceType: "auth", resourceId: user.id, status: "SUCCESS", context: { operation: "login-verify" } });
  setAuthCookies(c, access, refresh);
  return c.json({ success: true, access_token: access, refresh_token: refresh, token_type: "bearer", message: "Login verified successfully." });
});

authRoutes.post("/login/resend-otp", async (c) => {
  const data = await body(c, { token: str({ min: 1 }) });
  try {
    const claims = await decode(c.env, data.token, "otp");
    const user = await userById(c.var.sql, claims.sub);
    if (!user) throw new ApiError(404, MESSAGES.userNotFound);
    const code = await newLoginCode(c.env, user.id);
    sendLater(c.env, c.executionCtx, { to: user.email, subject: "Your new Eventara login code", html: otpEmailHtml(code) });
    const token = await emailToken(c.env, "otp", user.id, user.email);
    return c.json({ success: true, verification_token: token, message: "A new OTP has been sent to your email.", debug_otp: isDebug(c.env) ? code : null });
  } catch (err) {
    tokenFailure(err, 400);
  }
});

// --- Sessions -------------------------------------------------------------------------------

authRoutes.post("/logout", async (c) => {
  const data = await body(c, { refresh_token: str() });
  const sql = c.var.sql;
  try {
    const { tokenId } = await verifyRefreshToken(c.env, sql, data.refresh_token);
    await revokeRefreshToken(sql, tokenId);
  } catch (err) {
    if (!(err instanceof TokenError)) throw err;
    // Only a token that can never be a session is refused; expired or revoked ones log out.
    const message = err.message.toLowerCase();
    if (message.includes("invalid token") || message === "invalid refresh token") {
      audit(c, { userId: null, action: "LOGOUT", resourceType: "auth", resourceId: null, status: "FAILURE" });
      throw new ApiError(400, err.message);
    }
  }
  audit(c, { userId: null, action: "LOGOUT", resourceType: "auth", resourceId: null, status: "SUCCESS" });
  clearAuthCookies(c);
  return c.json({ success: true, message: "Logged out successfully." });
});

authRoutes.post("/refresh", async (c) => {
  const data = await body(c, { refresh_token: str({ min: 1 }) });
  const sql = c.var.sql;
  const fail = (status: 401 | 403 | 404, message: string): never => {
    audit(c, { userId: null, action: "VERIFY", resourceType: "auth", resourceId: null, status: "FAILURE", context: { operation: "refresh" } });
    throw new ApiError(status, message);
  };
  let verified: { sub: string; tokenId: string };
  try {
    verified = await verifyRefreshToken(c.env, sql, data.refresh_token);
  } catch (err) {
    if (!(err instanceof TokenError)) throw err;
    return fail(401, err.message.toLowerCase().includes("expired") ? MESSAGES.tokenExpired : err.message || MESSAGES.invalidToken);
  }
  // Revoke first: of two requests with the same token, only one rotates it.
  if (!(await revokeRefreshToken(sql, verified.tokenId))) fail(401, MESSAGES.invalidToken);
  const user = await userById(sql, verified.sub);
  if (!user) return fail(404, MESSAGES.userNotFound);
  if (isInactive(user)) fail(403, MESSAGES.inactive);
  if (graceExpired(user)) fail(403, MESSAGES.graceExpired);
  const access = await accessTokenFor(c.env, sql, user);
  const refresh = await refreshTokenFor(c.env, sql, user.id);
  audit(c, { userId: null, action: "VERIFY", resourceType: "auth", resourceId: null, status: "SUCCESS", context: { operation: "refresh" } });
  setAuthCookies(c, access, refresh);
  return c.json({ success: true, access_token: access, refresh_token: refresh, token_type: "bearer", message: "Token refreshed successfully." });
});

// --- Password reset -------------------------------------------------------------------------

authRoutes.post("/forgot-password", async (c) => {
  const data = await body(c, { email: email() });
  const sql = c.var.sql;
  const user = await userByEmail(sql, data.email);
  if (user && !isInactive(user)) {
    const security = await securityOf(sql, user.id);
    if (security?.email_verified) {
      const token = await emailToken(c.env, "password_reset", user.id, user.email);
      // A new link replaces the one before it.
      await c.env.TOKEN_STORE.getByName(user.id).put("password_reset", await sha256Hex(token), PASSWORD_RESET_TTL_SECONDS);
      sendLater(c.env, c.executionCtx, { to: user.email, subject: "Reset your Eventara password", html: resetPasswordEmailHtml(c.env.CORS_ORIGIN, token) });
    }
  }
  return c.json({ success: true, message: "If that email address is in our system, you will receive a password reset link shortly." });
});

authRoutes.post("/reset-password/:token", async (c) => {
  const data = await body(c, { new_password: str({ min: 8 }) });
  const sql = c.var.sql;
  const token = c.req.param("token");
  try {
    const claims = await decode(c.env, token, "password_reset");
    const stored = await c.env.TOKEN_STORE.getByName(claims.sub).take("password_reset");
    if (stored === null || !constantTimeEqual(stored, await sha256Hex(token))) {
      throw new TokenRefused(false, "Password reset token has already been used or is invalid");
    }
    const user = await userById(sql, claims.sub);
    if (!user) throw new ApiError(404, MESSAGES.userNotFound);
    const passwordHash = await hashString(data.new_password);
    const updated = await sql.begin(async (tx) => {
      const rows = await tx`UPDATE users SET password = ${passwordHash}, updated_at = now() WHERE id = ${user.id} RETURNING id`;
      if (rows.length === 0) return false;
      await tx`UPDATE user_security SET password_change_at = ${tx.unsafe(NOW_NAIVE)}, updated_at = now() WHERE user_id = ${user.id}`;
      return true;
    });
    if (!updated) throw new ApiError(404, MESSAGES.userNotFound);
    return c.json({ success: true, message: "Password has been reset successfully." });
  } catch (err) {
    tokenFailure(err, 400);
  }
});
