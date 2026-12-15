import { connect } from "node:net";
import { TARGET } from "./config.ts";
import { resetDurableObjects } from "./explorer.ts";
import { assertResettable, redisRefusal } from "./guard.ts";

// State an API keeps outside the database: login rate limits, login codes and reset tokens.
// It has to be reset with the database, or a run inherits the counters of the run before.
// The Python API keeps it in Redis, the Worker in Durable Objects.

// The suite's own Redis (docker-compose.yml) listens on 6380, so a run never clears the Redis a
// Python dev server uses on 6379. scripts/python-api.sh points the API at the same one.
const REDIS_URL = new URL(process.env.CONTRACT_REDIS_URL ?? "redis://localhost:6380");

/** FLUSHDB on the Python API's Redis (database 0, the only one it uses). */
function flushRedis(): Promise<void> {
  assertResettable("Redis", redisRefusal(REDIS_URL.href));
  const commands: string[][] = [];
  if (REDIS_URL.password) {
    const password = decodeURIComponent(REDIS_URL.password);
    commands.push(REDIS_URL.username ? ["AUTH", decodeURIComponent(REDIS_URL.username), password] : ["AUTH", password]);
  }
  commands.push(["SELECT", "0"], ["FLUSHDB"]);
  const request = commands.map((args) => `*${args.length}\r\n${args.map((a) => `$${Buffer.byteLength(a)}\r\n${a}\r\n`).join("")}`).join("");

  return new Promise((resolve, reject) => {
    const socket = connect(Number(REDIS_URL.port || 6379), REDIS_URL.hostname.replace(/^\[(.*)\]$/, "$1"));
    let reply = "";
    socket.on("connect", () => socket.write(request));
    socket.on("data", (chunk) => {
      reply += chunk.toString();
      const lines = reply.split("\r\n").filter(Boolean);
      if (lines.some((line) => line.startsWith("-"))) {
        socket.destroy();
        reject(new Error(`Redis at ${REDIS_URL.host}: ${reply.trim()}`));
      } else if (lines.length >= commands.length) {
        socket.end();
        resolve();
      }
    });
    socket.on("error", (err) => reject(new Error(`Redis at ${REDIS_URL.host}: ${err.message}`)));
  });
}

export async function resetTargetState() {
  if (TARGET === "python") await flushRedis();
  else await resetDurableObjects();
}
