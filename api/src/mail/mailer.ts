/** HTML-only, like the Python API's mails; a text part is optional. */
export type MailMessage = { to: string; subject: string; html: string; text?: string };

/**
 * Every email goes through this interface, so Email Service (in beta) can be
 * swapped for the Resend standby without touching callers.
 */
export interface Mailer {
  send(message: MailMessage): Promise<{ messageId: string }>;
}

/** Cloudflare Email Service through the `send_email` binding. */
export class EmailServiceMailer implements Mailer {
  constructor(
    private readonly binding: SendEmail,
    private readonly from: string,
  ) {}

  async send(message: MailMessage) {
    const { messageId } = await this.binding.send({ from: this.from, ...message });
    return { messageId };
  }
}

export function mailer(env: Env): Mailer {
  return new EmailServiceMailer(env.EMAIL, env.MAIL_FROM);
}

/**
 * infrastructure/messaging/email.py send_email: the Python API enqueues the mail and answers
 * without waiting for it. Here the send runs after the response (waitUntil); a failure is
 * logged, as a failed send_email job is. The queues step moves this onto JOBS for retries.
 */
export function sendLater(env: Env, ctx: { waitUntil(promise: Promise<unknown>): void }, message: MailMessage): void {
  ctx.waitUntil(
    mailer(env)
      .send(message)
      .then(
        () => {},
        (err) => console.error(`Mail "${message.subject}" to ${message.to} failed`, err),
      ),
  );
}
