import { describe, it } from "vitest";
import { expectContract } from "../src/contract.ts";
import { call, type Reply } from "../src/http.ts";
import { runs } from "../src/ported.ts";

// What main.py sets up around every route: the root and health routes, routing errors,
// security headers and CORS. These need no database.

const SECURITY_HEADERS = [
  "cross-origin-opener-policy",
  "cross-origin-resource-policy",
  "x-dns-prefetch-control",
  "x-frame-options",
  "strict-transport-security",
  "x-download-options",
  "x-content-type-options",
  "origin-agent-cluster",
  "x-permitted-cross-domain-policies",
  "referrer-policy",
  "x-xss-protection",
];

const CORS_HEADERS = [
  "access-control-allow-origin",
  "access-control-allow-credentials",
  "access-control-allow-methods",
  "access-control-allow-headers",
  "access-control-max-age",
  "vary",
];

/**
 * CORS as a browser acts on it: what is allowed, for how long, and whether caches must key on
 * Origin. Formatting a browser ignores is left out: the preflight's 200 "OK" (Starlette) or
 * 204 (Hono), the order of listed methods, and Vary: Accept-Encoding, which comes from
 * compression (GZipMiddleware in Python, the Cloudflare edge for the Worker).
 */
function cors(reply: Reply) {
  const header = (name: string) => reply.headers[name] as string | undefined;
  const list = (name: string) => header(name)?.split(",").map((s) => s.trim().toUpperCase()).sort();
  const vary = list("vary") ?? [];
  return {
    ok: reply.status >= 200 && reply.status < 300,
    allowOrigin: header("access-control-allow-origin") ?? null,
    allowCredentials: header("access-control-allow-credentials") ?? null,
    allowMethods: list("access-control-allow-methods") ?? null,
    allowHeaders: list("access-control-allow-headers") ?? null,
    maxAge: header("access-control-max-age") ?? null,
    varyOrigin: vary.includes("ORIGIN"),
  };
}

describe.runIf(runs("core"))("core", () => {
  it("GET /", async () => {
    await expectContract("core", "root", await call("GET", "/"));
  });

  it("GET /health", async () => {
    await expectContract("core", "health", await call("GET", "/health"));
  });

  it("an unknown path is a 404", async () => {
    await expectContract("core", "unknown-path", await call("GET", "/no-such-route"));
  });

  it("a known path with the wrong method is a 405", async () => {
    await expectContract("core", "wrong-method", await call("DELETE", "/health"));
  });

  it("HEAD on a GET route is a 405", async () => {
    await expectContract("core", "head", await call("HEAD", "/health"));
  });

  it("security headers are on every response, errors included", async () => {
    await expectContract("core", "security-headers", {
      ok: (await call("GET", "/health", { capture: SECURITY_HEADERS })).headers,
      notFound: (await call("GET", "/no-such-route", { capture: SECURITY_HEADERS })).headers,
    });
  });

  it("a preflight from a listed origin is allowed, with credentials", async () => {
    const reply = await call("OPTIONS", "/health", {
      headers: {
        Origin: "http://localhost:3001",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization,content-type",
      },
      capture: CORS_HEADERS,
    });
    await expectContract("core", "cors-preflight", cors(reply));
  });

  it("a simple request from a listed origin gets CORS headers", async () => {
    const reply = await call("GET", "/health", { headers: { Origin: "http://localhost:3000" }, capture: CORS_HEADERS });
    await expectContract("core", "cors-simple", { status: reply.status, body: reply.body, cors: cors(reply) });
  });

  it("an unlisted origin gets none", async () => {
    const reply = await call("GET", "/health", { headers: { Origin: "https://evil.example" }, capture: CORS_HEADERS });
    // The response must not name the origin. Whether it still varies on Origin is up to the API.
    const { varyOrigin: _, ...view } = cors(reply);
    await expectContract("core", "cors-unlisted", { status: reply.status, cors: view });
  });

  it("an OPTIONS that is not a preflight is a 405", async () => {
    await expectContract("core", "options-not-preflight", await call("OPTIONS", "/health"));
  });
});
