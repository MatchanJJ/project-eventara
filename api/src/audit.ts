import type postgres from "postgres";
import type { Context } from "hono";
import type { AppEnv } from "./app";

// controller/api/audit_helpers.py: safe_audit_log. Audit entries never fail the request: the
// write runs after the response (waitUntil) and its errors are only logged.

export type ActionType = "CREATE" | "READ" | "UPDATE" | "DELETE" | "LOGIN" | "LOGOUT" | "VERIFY" | "EXPORT" | "IMPORT";

export type AuditEntry = {
  userId: string | null;
  action: ActionType;
  resourceType: string;
  resourceId: string | null;
  status: "SUCCESS" | "FAILURE";
  oldValues?: Record<string, unknown> | null;
  newValues?: Record<string, unknown> | null;
  context?: Record<string, unknown>;
};

/**
 * The caller's address: request.client.host in the Python API. Workers put the client's
 * address in CF-Connecting-IP (wrangler dev sets it too).
 */
export function clientIp(c: Context<AppEnv>): string | null {
  return c.req.header("cf-connecting-ip") ?? null;
}

export function audit(c: Context<AppEnv>, entry: AuditEntry): void {
  const sql = c.var.sql;
  const context = { method: c.req.method, path: new URL(c.req.url).pathname, ...entry.context };
  const write = sql`
    INSERT INTO audit_logs (id, user_id, ip_address, user_agent, timestamp, action_type, resource_type, resource_id, status,
                            old_values, new_values, additional_context)
    VALUES (${crypto.randomUUID()}, ${entry.userId}, ${clientIp(c)}, ${c.req.header("user-agent") ?? null}, now(),
            ${entry.action}, ${entry.resourceType}, ${entry.resourceId}, ${entry.status},
            ${sql.json((entry.oldValues ?? null) as postgres.JSONValue)}, ${sql.json((entry.newValues ?? null) as postgres.JSONValue)},
            ${sql.json(context as postgres.JSONValue)})`.then(
    () => {},
    (err) => console.error("Audit log write failed", err),
  );
  c.executionCtx.waitUntil(write);
}
