import type { Context, Hono, MiddlewareHandler, NotFoundHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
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

/**
 * FastAPI's HTTPException(status_code, detail, headers): answers {success: false, message}
 * with the given status, and headers such as Retry-After or WWW-Authenticate.
 */
export class ApiError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    message: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

/** Throw to answer 422 with {success: false, message: "Validation failed.", errors}. */
export class RequestValidationError extends Error {
  constructor(readonly errors: ValidationErrorItem[]) {
    super("Validation failed.");
  }
}

/** Error responses in the shapes main.py uses, so the frontends see no difference. */
export function onError(err: Error, c: Context<any>) {
  if (err instanceof RequestValidationError) {
    return c.json({ success: false, message: "Validation failed.", errors: err.errors }, 422);
  }
  if (err instanceof ApiError) {
    return c.json({ success: false, message: err.message }, err.status, err.headers);
  }
  if (err instanceof HTTPException) {
    return c.json({ success: false, message: err.message }, err.status);
  }
  console.error(`Unhandled exception on ${c.req.method} ${new URL(c.req.url).pathname}`, err);
  const body: { success: false; message: string; debug?: string } = { success: false, message: "An unexpected error occurred" };
  if (isDebug(c.env)) body.debug = `${err.name}: ${err.message}`;
  return c.json(body, 500);
}

/**
 * Starlette's routing errors. They are raised before main.py's HTTPException handler can see
 * them (it is registered for FastAPI's subclass), so they keep Starlette's {"detail": ...} body:
 * 404 when no route has the path, 405 with an Allow header when routes have it for other methods.
 */
export function routingError(app: Hono<any>): NotFoundHandler {
  return (c) => {
    const allowed = allowedMethods(app, c.req.path);
    if (allowed.length === 0) return c.json({ detail: "Not Found" }, 404);
    return c.json({ detail: "Method Not Allowed" }, 405, { Allow: allowed.join(", ") });
  };
}

/** The methods the app's routes (not its middleware, which is registered as ALL) declare for a path. */
function allowedMethods(app: Hono<any>, path: string): string[] {
  const methods = new Set(app.routes.map((r) => r.method).filter((m) => m !== "ALL"));
  return [...methods].filter((method) => {
    const [matches] = app.router.match(method, path);
    return matches.some(([[, route]]) => route.method === method);
  });
}

/**
 * Starlette routes HEAD only to routes that declare it, so HEAD on a GET route is a 405 there,
 * where Hono would answer it from the GET handler. Send HEAD to the routing error instead.
 */
export function headAsDeclared(app: Hono<any>): MiddlewareHandler {
  const answer = routingError(app);
  return async (c, next) => (c.req.method === "HEAD" ? answer(c) : next());
}
