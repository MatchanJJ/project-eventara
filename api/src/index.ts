import { app } from "./app";
import { consume, type Job } from "./jobs/queue";
import { runSchedule } from "./jobs/schedules";

export { RateLimiter } from "./durable/rate-limiter";
export { TokenStore } from "./durable/token-store";

export default {
  fetch: app.fetch,
  queue: (batch, env, _ctx) => consume(batch as MessageBatch<Job>, env),
  scheduled: (controller, env, _ctx) => runSchedule(controller, env),
} satisfies ExportedHandler<Env, Job>;
