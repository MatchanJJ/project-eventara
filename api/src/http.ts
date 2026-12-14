import type { Context, MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { isDebug } from "./config";

/** The headers server/app/core/security/headers.py adds to every response. */
const SECURITY_HEADERS: Record<string, string> = {
  "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
  "Cross-Origin-Resource-Policy": "cross-origin",
  "X-DNS-Prefetch-Control": "off",
  "X-Frame-Options": "DENY",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
  "X-Download-Options": "noopen",
  "X-Content-Type-Options": "nosniff",
  "Origin-Agent-Cluster": "?1",
  "X-Permitted-Cross-Domain-Policies": "none",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-XSS-Protection": "1; mode=block",
};

export const securityHeaders: MiddlewareHandler = async (c, next) => {
  await next();
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) c.res.headers.set(name, value);
};

/** One item of a 422, as main.py's validation handler returns it with DEBUG off. */
export type ValidationErrorItem = { loc: (string | number)[]; msg: string; type: string };

/** Throw to answer 422 with {success: false, message: "Validation failed.", errors}. */
export class RequestValidationError extends Error {
  constructor(readonly errors: ValidationErrorItem[]) {
    super("Validation failed.");
  }
}

/** Error responses in the shapes main.py uses, so the frontends see no difference. */
export function onError(err: Error, c: Context<{ Bindings: Env }>) {
  if (err instanceof RequestValidationError) {
    return c.json({ success: false, message: "Validation failed.", errors: err.errors }, 422);
  }
  if (err instanceof HTTPException) {
    return c.json({ success: false, message: err.message }, err.status);
  }
  console.error(`Unhandled exception on ${c.req.method} ${new URL(c.req.url).pathname}`, err);
  const body: { success: false; message: string; debug?: string } = { success: false, message: "An unexpected error occurred" };
  if (isDebug(c.env)) body.debug = `${err.name}: ${err.message}`;
  return c.json(body, 500);
}

/** Starlette's 404 body, passed through main.py's HTTPException handler. */
export function notFound(c: Context) {
  return c.json({ success: false, message: "Not Found" }, 404);
}
