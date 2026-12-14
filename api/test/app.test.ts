import { exports } from "cloudflare:workers";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { describe, expect, it } from "vitest";
import { notFound, onError, RequestValidationError } from "../src/http";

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

  it("an unknown path is a 404 in main.py's shape", async () => {
    const res = await get("/nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ success: false, message: "Not Found" });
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
  app.notFound(notFound);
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
