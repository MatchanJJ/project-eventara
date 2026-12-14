import { createExecutionContext, createMessageBatch, createScheduledController, env, getQueueResult, runDurableObjectAlarm } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { handlers, type Job } from "../src/jobs/queue";
import { runSchedule, SCHEDULES } from "../src/jobs/schedules";
import { mailer } from "../src/mail";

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
  it("allows up to the limit in a window, then refuses", async () => {
    const stub = env.RATE_LIMITER.getByName("login:account:test");
    const results = [];
    for (let i = 0; i < 4; i++) results.push((await stub.hit(3, 60)).allowed);
    expect(results).toEqual([true, true, true, false]);
  });

  it("starts a new window when the alarm fires", async () => {
    const stub = env.RATE_LIMITER.getByName("login:account:alarm");
    await stub.hit(1, 60);
    expect((await stub.hit(1, 60)).allowed).toBe(false);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await stub.hit(1, 60)).allowed).toBe(true);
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
  it("each cron in wrangler.jsonc has a schedule, and enqueues its jobs", async () => {
    const sent: unknown[] = [];
    const fakeEnv = { JOBS: { send: async (job: unknown) => void sent.push(job) } } as unknown as Env;
    await runSchedule(createScheduledController({ cron: "*/15 * * * *" }), fakeEnv);
    expect(sent).toEqual(SCHEDULES["*/15 * * * *"]!.map((type) => ({ type })));
    expect(Object.keys(SCHEDULES).sort()).toEqual(["*/15 * * * *", "*/5 * * * *", "0 0 * * *"].sort());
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
