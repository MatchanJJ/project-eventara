import { Hono } from "hono";
import type { AppEnv } from "../app";
import { currentUserId } from "../auth/current-user";
import { NOW_NAIVE } from "../db";
import { activeRoleName } from "./queries";

// The "Profile" routes of controller/api/user_route.py. Only GET /user/me/permissions so far:
// the auth contracts read it to check access tokens. The rest come with the users step.

export const profileRoutes = new Hono<AppEnv>();

/**
 * rbac_repository.get_effective_permissions: "feature:action" → allowed, for enabled features.
 * The user's active grants win over the permissions of their active role.
 */
profileRoutes.get("/me/permissions", async (c) => {
  const userId = await currentUserId(c);
  const sql = c.var.sql;
  const role = await activeRoleName(sql, userId);
  const grants = await sql<{ key: string; allow: boolean }[]>`
    SELECT f.slug || ':' || lower(g.action::text) AS key, g.effect = 'ALLOW' AS allow
    FROM user_grants g JOIN features f ON f.id = g.feature_id
    WHERE g.user_id = ${userId} AND f.is_enabled IS true
      AND (g.starts_at IS NULL OR g.starts_at <= ${sql.unsafe(NOW_NAIVE)})
      AND (g.expires_at IS NULL OR g.expires_at > ${sql.unsafe(NOW_NAIVE)})`;
  const permissions: Record<string, boolean> = {};
  if (role) {
    const rows = await sql<{ key: string; allow: boolean }[]>`
      SELECT f.slug || ':' || lower(rp.action::text) AS key, rp.effect = 'ALLOW' AS allow
      FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN features f ON f.id = rp.feature_id
      WHERE r.name = ${role} AND f.is_enabled IS true`;
    for (const row of rows) permissions[row.key] = row.allow;
  }
  for (const row of grants) permissions[row.key] = row.allow;
  return c.json({ success: true, permissions });
});
