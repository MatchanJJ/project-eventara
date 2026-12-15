import { Hono } from "hono";
import { cors } from "hono/cors";
import { authRoutes } from "./auth/routes";
import { allowedOrigins } from "./config";
import { createSql, type Sql } from "./db";
import { headAsDeclared, onError, routingError, securityHeaders } from "./http";
import { accountSettingsRoutes } from "./users/account-settings";
import { profileRoutes } from "./users/profile";

export type AppEnv = { Bindings: Env; Variables: { sql: Sql } };

export const app = new Hono<AppEnv>();

app.use(securityHeaders);

// A database client per request (it connects on its first query), closed after the response.
app.use(async (c, next) => {
  const sql = createSql(c.env);
  c.set("sql", sql);
  try {
    await next();
  } finally {
    c.executionCtx.waitUntil(sql.end({ timeout: 5 }));
  }
});

// Same policy as FastAPI's CORSMiddleware in main.py: listed origins, credentials, any method and header.
// Like Starlette, only an OPTIONS with Origin and Access-Control-Request-Method is a preflight;
// any other OPTIONS goes on to routing (and a 405), where Hono's cors would answer every OPTIONS.
app.use((c, next) => {
  if (c.req.method === "OPTIONS" && !(c.req.header("Origin") && c.req.header("Access-Control-Request-Method"))) return next();
  const origins = allowedOrigins(c.env);
  return cors({
    origin: (origin) => (origins.includes("*") || origins.includes(origin) ? origin : null),
    credentials: true,
    allowMethods: ["GET", "HEAD", "PUT", "PATCH", "POST", "DELETE", "OPTIONS"],
    // Starlette's default: browsers may reuse a preflight for 10 minutes.
    maxAge: 600,
  })(c, next);
});

app.use(headAsDeclared(app));

app.get("/", (c) =>
  c.json({
    name: "Eventara API",
    version: c.env.APP_VERSION,
    description: "API for Eventara, the ultimate event management platform by Davao Defi.",
    docs: "/docs",
  }),
);

app.get("/health", (c) => c.json({ status: "ok" }));

// Route modules, mounted as they are ported.
app.route("/auth", authRoutes);
app.route("/user", accountSettingsRoutes);
app.route("/user", profileRoutes);

app.notFound(routingError(app));
app.onError(onError);
