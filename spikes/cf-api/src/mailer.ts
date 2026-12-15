/**
 * The mailer interface the plan puts every send behind, so Email Service (beta)
 * can be swapped for Resend without touching callers.
 */
export type MailMessage = { to: string; subject: string; html: string; text: string };

export interface Mailer {
  send(message: MailMessage): Promise<{ messageId: string }>;
}

/** Cloudflare Email Service through the Workers `send_email` binding. */
export class EmailServiceMailer implements Mailer {
  constructor(
    private readonly binding: SendEmail,
    private readonly from: string,
  ) {}

  async send(message: MailMessage) {
    const result = await this.binding.send({ from: this.from, ...message });
    return { messageId: result.messageId };
  }
}
