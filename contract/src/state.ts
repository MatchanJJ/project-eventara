import { connect } from "node:net";
import { TARGET } from "./config.ts";

// State an API keeps outside the database: login rate limits, login codes and reset tokens.
// It has to be reset with the database, or a run inherits the counters of the run before.
// The Python API keeps it in Redis; the Worker will keep it in Durable Objects, and its reset
// comes with the auth port.

const REDIS_URL = new URL(process.env.CONTRACT_REDIS_URL ?? "redis://localhost:6379");

/** FLUSHALL on the Python API's Redis, which must be one used only by the contract suite. */
function flushRedis(): Promise<void> {
  const commands: string[][] = [];
  if (REDIS_URL.password) {
    const password = decodeURIComponent(REDIS_URL.password);
    commands.push(REDIS_URL.username ? ["AUTH", decodeURIComponent(REDIS_URL.username), password] : ["AUTH", password]);
  }
  commands.push(["FLUSHALL"]);
  const request = commands.map((args) => `*${args.length}\r\n${args.map((a) => `$${Buffer.byteLength(a)}\r\n${a}\r\n`).join("")}`).join("");

  return new Promise((resolve, reject) => {
    const socket = connect(Number(REDIS_URL.port || 6379), REDIS_URL.hostname);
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
}
