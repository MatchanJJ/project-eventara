/**
 * Background jobs on Cloudflare Queues (replaces SQS + the worker Lambda).
 * A job is `{ type, payload }`; handlers register by type as their features
 * are ported. A message with no handler is retried, so it ends in the
 * dead-letter queue instead of being dropped.
 */
export type Job = { type: string; payload?: Record<string, unknown> };

export type JobHandler = (payload: Record<string, unknown>, env: Env) => Promise<void>;

/** Filled in as features are ported, e.g. `handlers.send_email = sendEmailJob`. */
export const handlers: Record<string, JobHandler> = {};

export async function enqueue(env: Env, job: Job, options?: QueueSendOptions): Promise<void> {
  await env.JOBS.send(job, options);
}

export async function consume(batch: MessageBatch<Job>, env: Env): Promise<void> {
  for (const message of batch.messages) {
    const { type, payload = {} } = message.body;
    const handler = handlers[type];
    if (!handler) {
      console.error(`No handler for job type ${JSON.stringify(type)} (attempt ${message.attempts})`);
      message.retry();
      continue;
    }
    try {
      await handler(payload, env);
      message.ack();
    } catch (err) {
      console.error(`Job ${type} failed (attempt ${message.attempts})`, err);
      message.retry();
    }
  }
}
