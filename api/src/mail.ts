/**
 * Every email goes through this interface, so Email Service (in beta) can be
 * swapped for the Resend standby without touching callers.
 */
export type MailMessage = { to: string; subject: string; html: string; text: string };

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
