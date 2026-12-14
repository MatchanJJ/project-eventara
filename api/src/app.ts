import { Hono } from "hono";
import { cors } from "hono/cors";
import { allowedOrigins } from "./config";
import { notFound, onError, securityHeaders } from "./http";

export type AppEnv = { Bindings: Env };

export const app = new Hono<AppEnv>();

app.use(securityHeaders);

// Same policy as FastAPI's CORSMiddleware in main.py: listed origins, credentials, any method and header.
app.use((c, next) => {
  const origins = allowedOrigins(c.env);
  return cors({
    origin: (origin) => (origins.includes("*") || origins.includes(origin) ? origin : null),
    credentials: true,
    allowMethods: ["GET", "HEAD", "PUT", "PATCH", "POST", "DELETE", "OPTIONS"],
  })(c, next);
});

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

app.notFound(notFound);
app.onError(onError);
