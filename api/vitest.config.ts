import { readFileSync } from "node:fs";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Secrets come from .dev.vars.example in tests, so CI needs no .dev.vars.
const secrets = Object.fromEntries(
  readFileSync(new URL("./.dev.vars.example", import.meta.url), "utf8")
    .split("\n")
    .filter((line) => /^[A-Z_]+=/.test(line))
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
);

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: secrets,
        // The Docker Postgres from docker-compose.yml, or a CI service container.
        hyperdrives: {
          HYPERDRIVE: process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/eventara",
        },
      },
    }),
  ],
});
