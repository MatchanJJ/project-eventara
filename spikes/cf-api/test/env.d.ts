/// <reference types="vite/client" />

// Types `exports.default` from "cloudflare:workers" in tests as the Worker's own entry module.
declare namespace Cloudflare {
  interface GlobalProps {
    mainModule: typeof import("../src/index");
  }
}
