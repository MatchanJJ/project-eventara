/**
 * Settings read from the Worker's vars, with the same rules as the Python
 * settings (server/app/core/config). Values are strings in Wrangler vars.
 */
export function isDebug(env: Env): boolean {
  return ["1", "true", "yes", "on"].includes(String(env.DEBUG).toLowerCase());
}

/** ALLOWED_ORIGINS, comma-separated. "*" is refused unless DEBUG is on, since CORS sends credentials. */
export function allowedOrigins(env: Env): string[] {
  const origins = String(env.ALLOWED_ORIGINS)
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  if (origins.includes("*") && !isDebug(env)) {
    throw new Error("ALLOWED_ORIGINS must list explicit origins when DEBUG is off; '*' is unsafe with credentialed CORS");
  }
  return origins;
}
