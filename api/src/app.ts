import { Hono } from "hono";
import { cors } from "hono/cors";
import { allowedOrigins } from "./config";
import { headAsDeclared, onError, routingError, securityHeaders } from "./http";

export type AppEnv = { Bindings: Env };

export const app = new Hono<AppEnv>();

app.use(securityHeaders);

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

// Route modules are mounted here as they are ported (auth, users, events, venues, ...).

app.notFound(routingError(app));
app.onError(onError);
