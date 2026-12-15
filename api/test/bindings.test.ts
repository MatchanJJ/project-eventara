import { createExecutionContext, createMessageBatch, createScheduledController, env, getQueueResult, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { handlers, type Job } from "../src/jobs/queue";
import { runSchedule, SCHEDULES } from "../src/jobs/schedules";
import { mailer } from "../src/mail/mailer";
import wranglerJsonc from "../wrangler.jsonc?raw";

/** wrangler.jsonc as JSON: comments outside strings and trailing commas removed. */
const wranglerConfig = JSON.parse(
  wranglerJsonc
    .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_m, str: string | undefined) => str ?? "")
    .replace(/("(?:\\.|[^"\\])*")|,(\s*[}\]])/g, (_m, str: string | undefined, close: string | undefined) => str ?? close!),
) as { triggers: { crons: string[] } };

// Each binding in wrangler.jsonc, working under Miniflare's local emulation.

describe("R2 (UPLOADS)", () => {
  it("stores and reads an object", async () => {
    await env.UPLOADS.put("event-banner/test.txt", "hello", { httpMetadata: { contentType: "text/plain" } });
    const obj = await env.UPLOADS.get("event-banner/test.txt");
    expect(await obj?.text()).toBe("hello");
    expect(obj?.httpMetadata?.contentType).toBe("text/plain");
  });
});

describe("Durable Object (RATE_LIMITER)", () => {
  it("counts hits in a fixed window and says when it ends", async () => {
    const stub = env.RATE_LIMITER.getByName("login:account:test");
    const counts = [];
    for (let i = 0; i < 3; i++) counts.push((await stub.hit(60)).count);
    expect(counts).toEqual([1, 2, 3]);
    expect((await stub.hit(60)).ttl).toBe(60);
  });

  it("starts a new window when the alarm fires", async () => {
    const stub = env.RATE_LIMITER.getByName("login:account:alarm");
    await stub.hit(1);
    expect((await stub.hit(1)).count).toBe(2);
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec("UPDATE rate_window SET resets_at = 0");
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await stub.hit(1)).count).toBe(1);
  });
});

describe("Durable Object (TOKEN_STORE)", () => {
  it("hands out a secret once, as GETDEL does", async () => {
    const stub = env.TOKEN_STORE.getByName("user-1");
    await stub.put("otp", "first", 60);
    await stub.put("otp", "second", 60);
    expect(await stub.take("otp")).toBe("second");
    expect(await stub.take("otp")).toBeNull();
  });

  it("does not hand out an expired secret", async () => {
    const stub = env.TOKEN_STORE.getByName("user-2");
    await stub.put("password_reset", "hash", 60);
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec("UPDATE secret SET expires_at = 0");
    });
    expect(await stub.take("password_reset")).toBeNull();
  });
});

describe("Queues (JOBS)", () => {
  const batch = (type: string) => createMessageBatch<Job>("eventara-jobs", [{ id: "m1", timestamp: Date.now(), attempts: 1, body: { type, payload: { n: 1 } } }]);

  it("acks a job its handler completes", async () => {
    const seen = vi.fn(async () => {});
    handlers.test_ok = seen;
    const b = batch("test_ok");
    const ctx = createExecutionContext();
    await worker.queue(b, env, ctx);
    expect(seen).toHaveBeenCalledWith({ n: 1 }, env);
    expect((await getQueueResult(b, ctx)).explicitAcks).toEqual(["m1"]);
  });

  it("retries a job whose handler throws, and one with no handler", async () => {
    handlers.test_fail = async () => {
      throw new Error("nope");
    };
    for (const type of ["test_fail", "no_such_job"]) {
      const b = batch(type);
      const ctx = createExecutionContext();
      await worker.queue(b, env, ctx);
      expect((await getQueueResult(b, ctx)).retryMessages.map((m) => m.msgId)).toEqual(["m1"]);
    }
  });

  it("accepts a send on the producer binding", async () => {
    await expect(env.JOBS.send({ type: "test_ok" })).resolves.not.toThrow();
  });
});

describe("Cron Triggers", () => {
  it("the crons in wrangler.jsonc and the schedules are the same set", () => {
    expect(wranglerConfig.triggers.crons.length).toBeGreaterThan(0);
    expect(Object.keys(SCHEDULES).sort()).toEqual([...wranglerConfig.triggers.crons].sort());
  });

  it.each(Object.keys(SCHEDULES))("%s enqueues its jobs", async (cron) => {
    const sent: unknown[] = [];
    const fakeEnv = { JOBS: { send: async (job: unknown) => void sent.push(job) } } as unknown as Env;
    await runSchedule(createScheduledController({ cron }), fakeEnv);
    expect(sent).toEqual(SCHEDULES[cron]!.map((type) => ({ type })));
  });

  it("runs through the Worker's scheduled handler", async () => {
    await expect(worker.scheduled(createScheduledController({ cron: "0 0 * * *" }), env, createExecutionContext())).resolves.toBeUndefined();
  });

  it("an unknown cron is an error, not a silent no-op", async () => {
    await expect(runSchedule(createScheduledController({ cron: "1 1 * * *" }), env)).rejects.toThrow(/No schedule/);
  });
});

describe("Email Service (EMAIL)", () => {
  it("accepts a message and returns its id", async () => {
    const { messageId } = await mailer(env).send({ to: "someone@example.test", subject: "Hi", text: "Hi", html: "<p>Hi</p>" });
    expect(messageId).toBeTruthy();
  });
});

describe("Hyperdrive (HYPERDRIVE)", () => {
  it("points at the local Postgres", () => {
    expect(env.HYPERDRIVE.connectionString).toMatch(/^postgres(ql)?:\/\//);
  });
});
