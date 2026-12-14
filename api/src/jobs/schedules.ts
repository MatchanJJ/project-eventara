import { enqueue } from "./queue";

/**
 * Cron Triggers that replace the five EventBridge schedules in
 * infra/terraform/scheduler.tf. Each cron enqueues jobs, as the schedules did.
 * The status syncs move from every minute to every 15 minutes (decided in the plan).
 * Keep the keys in step with `triggers.crons` in wrangler.jsonc.
 */
export const SCHEDULES: Record<string, string[]> = {
  "*/15 * * * *": ["sync_event_session_statuses_job", "sync_event_statuses_job", "send_session_reminders_job"],
  "*/5 * * * *": ["finalize_due_account_deletions_job"],
  "0 0 * * *": ["revoke_expired_tokens_job"],
};

export async function runSchedule(controller: ScheduledController, env: Env): Promise<void> {
  const jobs = SCHEDULES[controller.cron];
  if (!jobs) throw new Error(`No schedule for cron ${JSON.stringify(controller.cron)}`);
  for (const type of jobs) await enqueue(env, { type });
}
