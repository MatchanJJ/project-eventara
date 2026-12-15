import { exports } from "cloudflare:workers";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { describe, expect, it } from "vitest";
import { onError, RequestValidationError, routingError } from "../src/http";

const get = (path: string, init?: RequestInit) => exports.default.fetch(`http://api.test${path}`, init);

describe("routes kept from main.py", () => {
  it("GET / describes the API", async () => {
    const res = await get("/");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      name: "Eventara API",
      version: "0.1.0",
      description: "API for Eventara, the ultimate event management platform by Davao Defi.",
      docs: "/docs",
    });
  });

  it("GET /health", async () => {
    expect(await (await get("/health")).json()).toEqual({ status: "ok" });
  });

});

// Starlette raises these before main.py's handler sees them, so they keep its {"detail": ...} body.
// Captured from server/main.py with TestClient on 2026-12-14.
describe("routing errors match FastAPI", () => {
  it("an unknown path is a 404", async () => {
    for (const method of ["GET", "PUT"]) {
      const res = await get("/nope", { method });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ detail: "Not Found" });
    }
  });

  it("a known path with the wrong method is a 405 with Allow", async () => {
    for (const [method, path] of [["POST", "/health"], ["DELETE", "/"]] as const) {
      const res = await get(path, { method });
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("GET");
      expect(await res.json()).toEqual({ detail: "Method Not Allowed" });
    }
  });

  it("HEAD on a GET route is a 405 with no body", async () => {
    const res = await get("/health", { method: "HEAD" });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET");
    expect(await res.text()).toBe("");
  });

  it("an OPTIONS that is not a preflight is a 405", async () => {
    for (const headers of [{}, { Origin: "http://localhost:3000" }] as Record<string, string>[]) {
      const res = await get("/health", { method: "OPTIONS", headers });
      expect(res.status).toBe(405);
      expect(await res.json()).toEqual({ detail: "Method Not Allowed" });
    }
  });

  it("routes with path parameters count, and middleware does not", async () => {
    const app = new Hono();
    app.use(async (_c, next) => next());
    app.get("/events/:id", (c) => c.text("ok"));
    app.patch("/events/:id", (c) => c.text("ok"));
    app.notFound(routingError(app));
    const res = await app.request("/events/42", { method: "DELETE" });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, PATCH");
    expect((await app.request("/venues/42")).status).toBe(404);
  });
});

describe("security headers (server/app/core/security/headers.py)", () => {
  it("are on every response, errors included", async () => {
    for (const path of ["/health", "/nope"]) {
      const res = await get(path);
      expect(res.headers.get("x-frame-options")).toBe("DENY");
      expect(res.headers.get("strict-transport-security")).toBe("max-age=31536000; includeSubDomains; preload");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    }
  });
});

describe("CORS", () => {
  it("answers a preflight from a listed origin, with credentials and the asked headers", async () => {
    const res = await get("/health", {
      method: "OPTIONS",
      headers: {
        Origin: "http://localhost:3001",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization,content-type",
      },
    });
    expect(res.status).toBeLessThan(300);
    expect(res.headers.get("access-control-allow-origin")).toBe("http://localhost:3001");
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
    expect(res.headers.get("access-control-allow-headers")?.toLowerCase()).toContain("authorization");
    expect(res.headers.get("access-control-max-age")).toBe("600");
  });

  it("gives an unlisted origin no CORS headers", async () => {
    const res = await get("/health", { headers: { Origin: "https://evil.example" } });
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("error shapes", () => {
  const app = new Hono<{ Bindings: Env }>();
  app.get("/boom", () => {
    throw new Error("kaboom");
  });
  app.get("/http", () => {
    throw new HTTPException(403, { message: "Forbidden." });
  });
  app.get("/invalid", () => {
    throw new RequestValidationError([{ loc: ["query", "page"], msg: "Input should be greater than or equal to 1", type: "greater_than_equal" }]);
  });
  app.notFound(routingError(app));
  app.onError(onError);
  const run = (path: string, debug = "false") => app.request(path, {}, { DEBUG: debug } as unknown as Env);

  it("500 hides the error unless DEBUG is on", async () => {
    expect(await (await run("/boom")).json()).toEqual({ success: false, message: "An unexpected error occurred" });
    expect(await (await run("/boom", "true")).json()).toEqual({ success: false, message: "An unexpected error occurred", debug: "Error: kaboom" });
  });

  it("HTTP errors keep their status and message", async () => {
    const res = await run("/http");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ success: false, message: "Forbidden." });
  });

  it("422 lists the validation errors", async () => {
    const res = await run("/invalid");
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      success: false,
      message: "Validation failed.",
      errors: [{ loc: ["query", "page"], msg: "Input should be greater than or equal to 1", type: "greater_than_equal" }],
    });
  });
});
