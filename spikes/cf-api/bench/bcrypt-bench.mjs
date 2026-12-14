// Times bcryptjs inside workerd (the Workers runtime), from outside the Worker:
// Workers' clocks don't advance during pure CPU work, so in-Worker timers read ~0.
//
//   npm run bench:bcrypt            # starts `wrangler dev` itself
//   BENCH_URL=https://... npm run bench:bcrypt   # times a deployed Worker instead (includes network)
//
// Each sample is one request; the no-op route's median is subtracted as the request overhead.
import { spawn } from "node:child_process";

const RUNS = Number(process.env.BENCH_RUNS ?? 9);
const COSTS = (process.env.BENCH_COSTS ?? "10,11,12").split(",").map(Number);
const PORT = 8799;

let devServer;
let base = process.env.BENCH_URL;
if (!base) {
  base = `http://127.0.0.1:${PORT}`;
  // Own process group, so stopping it also stops the workerd processes wrangler starts.
  devServer = spawn(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "dev", "--port", String(PORT), "--ip", "127.0.0.1"], {
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    stdio: "ignore",
    detached: true,
  });
  await waitFor(`${base}/spike/noop`);
}

try {
  const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  const time = async (path, body) => {
    const t = performance.now();
    const res = await fetch(base + path, body ? { method: "POST", body: JSON.stringify(body) } : undefined);
    const json = await res.json();
    if (!res.ok) throw new Error(`${path}: ${res.status} ${JSON.stringify(json)}`);
    return { ms: performance.now() - t, json };
  };

  for (let i = 0; i < 3; i++) await time("/spike/noop"); // warm up
  const noopRuns = [];
  for (let i = 0; i < RUNS; i++) noopRuns.push((await time("/spike/noop")).ms); // one at a time, like the samples
  const noop = median(noopRuns);

  const rows = [];
  for (const cost of COSTS) {
    await time("/spike/bcrypt/hash", { password: "warm-up", cost }); // JIT warm-up
    const hashes = [];
    const verifies = [];
    let hash;
    for (let i = 0; i < RUNS; i++) {
      const h = await time("/spike/bcrypt/hash", { password: "correct horse battery staple", cost });
      hashes.push(h.ms - noop);
      hash = h.json.hash;
    }
    for (let i = 0; i < RUNS; i++) {
      verifies.push((await time("/spike/bcrypt/verify", { password: "correct horse battery staple", hash })).ms - noop);
    }
    rows.push({ cost, "hash median ms": median(hashes).toFixed(0), "verify median ms": median(verifies).toFixed(0), "verify max ms": Math.max(...verifies).toFixed(0) });
  }
  console.log(`target: ${base}  runs per cell: ${RUNS}  request overhead (no-op median): ${noop.toFixed(1)} ms`);
  console.table(rows);
} finally {
  if (devServer) process.kill(-devServer.pid, "SIGTERM");
}

async function waitFor(url) {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`wrangler dev did not answer at ${url}`);
}
