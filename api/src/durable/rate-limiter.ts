import { DurableObject } from "cloudflare:workers";

/**
 * Fixed-window counter, one object per limit key (e.g. "login:account:<id>").
 * Replaces the Redis INCR + EXPIRE limiter. The auth step builds the login,
 * OTP and reset-token stores on this.
 */
export class RateLimiter extends DurableObject<Env> {
  /** Counts one hit; returns whether it is within `limit` for the current window. */
  async hit(limit: number, windowSeconds: number): Promise<{ allowed: boolean; count: number; resetAt: number }> {
    const now = Date.now();
    let window = await this.ctx.storage.get<{ count: number; resetAt: number }>("window");
    if (!window || window.resetAt <= now) {
      window = { count: 0, resetAt: now + windowSeconds * 1000 };
      await this.ctx.storage.setAlarm(window.resetAt); // clears storage when the window ends
    }
    window.count += 1;
    await this.ctx.storage.put("window", window);
    return { allowed: window.count <= limit, count: window.count, resetAt: window.resetAt };
  }

  async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}
