import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Tests run inside workerd. HYPERDRIVE points at a local Postgres loaded by scripts/load-db.sh
// (in CI, a postgres service container); override with SPIKE_DATABASE_URL.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        hyperdrives: {
          HYPERDRIVE: process.env.SPIKE_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/eventara_spike",
        },
      },
    }),
  ],
  test: {
    // sanitize-html and xss are CommonJS. Wrangler's esbuild bundle handles them; Vitest's module runner needs them pre-bundled.
    deps: { optimizer: { ssr: { enabled: true, include: ["sanitize-html", "xss"] } } },
  },
});
