import { DurableObject } from "cloudflare:workers";

/**
 * Short-lived secrets for one user, replacing the Redis keys otp:{user_id} (the hash of the
 * login code) and pwd_reset:{user_id} (the hash of the reset link's token). One object per
 * user id. put() overwrites, as SET does; take() reads and deletes, as GETDEL does, so a
 * secret can be used once. State lives in a SQL table, so a test run can clear it.
 */
export class TokenStore extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS secret (kind TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER NOT NULL)");
  }

  async put(kind: string, value: string, ttlSeconds: number): Promise<void> {
    const expiresAt = Date.now() + ttlSeconds * 1000;
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO secret (kind, value, expires_at) VALUES (?, ?, ?)", kind, value, expiresAt);
    await this.scheduleCleanup();
  }

  /** The stored value if it has not expired, deleting it either way. */
  async take(kind: string): Promise<string | null> {
    const sql = this.ctx.storage.sql;
    const row = sql.exec<{ value: string; expires_at: number }>("SELECT value, expires_at FROM secret WHERE kind = ?", kind).toArray()[0];
    if (!row) return null;
    sql.exec("DELETE FROM secret WHERE kind = ?", kind);
    return row.expires_at > Date.now() ? row.value : null;
  }

  async alarm(): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM secret WHERE expires_at <= ?", Date.now());
    await this.scheduleCleanup();
  }

  private async scheduleCleanup() {
    const next = this.ctx.storage.sql.exec<{ at: number | null }>("SELECT min(expires_at) AS at FROM secret").one().at;
    if (next === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(next);
  }
}
