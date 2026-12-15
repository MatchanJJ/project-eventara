import { DurableObject } from "cloudflare:workers";

/**
 * A fixed-window counter, one object per limit key (e.g. "login:account:<email>"), replacing
 * the Redis INCR + EXPIRE NX limiter: the window starts at the first hit and is not extended
 * by later ones. State lives in a SQL table, so a test run can clear every object with one
 * DELETE through the local explorer.
 */
export class RateLimiter extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS rate_window (id INTEGER PRIMARY KEY CHECK (id = 1), hits INTEGER NOT NULL, resets_at INTEGER NOT NULL)");
  }

  /**
   * Counts one hit. Returns the count in the current window and the seconds until it ends,
   * rounded as Redis TTL rounds them.
   */
  async hit(windowSeconds: number): Promise<{ count: number; ttl: number }> {
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    const current = sql.exec<{ hits: number; resets_at: number }>("SELECT hits, resets_at FROM rate_window WHERE id = 1").toArray()[0];
    let hits: number;
    let resetsAt: number;
    if (!current || current.resets_at <= now) {
      hits = 1;
      resetsAt = now + windowSeconds * 1000;
      sql.exec("INSERT OR REPLACE INTO rate_window (id, hits, resets_at) VALUES (1, ?, ?)", hits, resetsAt);
      await this.ctx.storage.setAlarm(resetsAt);
    } else {
      hits = current.hits + 1;
      resetsAt = current.resets_at;
      sql.exec("UPDATE rate_window SET hits = ? WHERE id = 1", hits);
    }
    return { count: hits, ttl: Math.max(0, Math.round((resetsAt - now) / 1000)) };
  }

  /** Drops a window that has ended, so idle objects keep no state. */
  async alarm(): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM rate_window WHERE resets_at <= ?", Date.now());
  }
}
