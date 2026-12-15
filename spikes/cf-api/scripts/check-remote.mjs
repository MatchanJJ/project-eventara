// Sends every golden request to a deployed Worker and compares the answers,
// and reports the latency of each. For the step that needs real accounts:
//
//   node scripts/check-remote.mjs https://eventara-api-spike.<subdomain>.workers.dev
//
// The database behind it must hold contract/schema.sql and contract/seed.sql.
import { readdir, readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";

const base = process.argv[2]?.replace(/\/+$/, "");
if (!base) {
  console.error("usage: node scripts/check-remote.mjs <worker base url>");
  process.exit(2);
}

const dir = new URL("../contract/golden/", import.meta.url);
let failed = 0;
for (const file of (await readdir(dir)).filter((f) => f.endsWith(".json")).sort()) {
  const golden = JSON.parse(await readFile(new URL(file, dir), "utf8"));
  const params = new URLSearchParams(Object.entries(golden.request.params).map(([k, v]) => [k, String(v)]));
  const times = [];
  let res, body;
  for (let i = 0; i < 3; i++) {
    const t = performance.now();
    res = await fetch(`${base}/events/public?${params}`);
    body = await res.json();
    times.push(performance.now() - t);
  }
  const ok = res.status === golden.status && isDeepStrictEqual(body, golden.body);
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${file.padEnd(24)} ${times.map((t) => `${t.toFixed(0)}ms`).join(" ")}`);
}
process.exit(failed ? 1 : 0);
