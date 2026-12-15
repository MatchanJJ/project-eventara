import { TARGET } from "./config.ts";

/**
 * The modules the Hono API serves so far. Each port step adds its module here, and the
 * contracts recorded from the Python API must then pass against the Worker unchanged.
 */
export const HONO_PORTED = ["core", "auth", "account-settings"] as const;

/** Whether a module's contracts run against the current target. Python runs them all. */
export function runs(module: string): boolean {
  return TARGET === "python" || (HONO_PORTED as readonly string[]).includes(module);
}
