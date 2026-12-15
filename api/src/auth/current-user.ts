import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import type { AppEnv } from "../app";
import { isDebug } from "../config";
import { ApiError } from "../http";
import { TokenError, verifyToken } from "../security/tokens";

// controller/dependencies/auth_depends.py: the access token comes from Authorization: Bearer,
// or, when that header is missing or not a bearer, from the access_token cookie.

const CHALLENGE = { "WWW-Authenticate": "Bearer" };

/** FastAPI's HTTPBearer: the credentials of a well-formed "Bearer <token>" header, else null. */
function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const space = header.indexOf(" ");
  const scheme = space < 0 ? header : header.slice(0, space);
  const credentials = space < 0 ? "" : header.slice(space + 1).trim();
  if (!scheme || !credentials || scheme.toLowerCase() !== "bearer") return null;
  return credentials;
}

/** get_current_user_id: the user id of a valid access token, or a 401 with WWW-Authenticate. */
export async function currentUserId(c: Context<AppEnv>): Promise<string> {
  const token = bearerToken(c.req.header("authorization")) ?? getCookie(c, "access_token");
  if (!token) throw new ApiError(401, "Not authenticated", CHALLENGE);
  try {
    const claims = await verifyToken(c.env, token, "access");
    return claims.sub;
  } catch (err) {
    if (!(err instanceof TokenError)) throw err;
    throw new ApiError(401, isDebug(c.env) ? err.message : "Not authenticated", CHALLENGE);
  }
}
