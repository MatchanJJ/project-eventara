import { MAILPIT_URL, TARGET } from "./config.ts";

// Where each API's mail can be read back. The Python API sends SMTP to Mailpit; the Worker
// will send through the Email Service binding, which `wrangler dev` writes to files, and its
// reader comes with the auth port (step 5).

export type Mail = { to: string; subject: string; text: string; html: string };

export interface Mailbox {
  clear(): Promise<void>;
  /** The newest mail to an address, waiting for it to arrive. */
  latest(to: string, options?: { subject?: RegExp; after?: number }): Promise<Mail>;
}

type MailpitSummary = { ID: string; Subject: string; Created: string; To: { Address: string }[] };

const mailpit: Mailbox = {
  async clear() {
    const res = await fetch(`${MAILPIT_URL}/api/v1/messages`, { method: "DELETE" });
    if (!res.ok) throw new Error(`Mailpit at ${MAILPIT_URL} answered ${res.status}`);
  },

  async latest(to, { subject, after = 0 } = {}) {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const search = new URLSearchParams({ query: `to:"${to}"` });
      const res = await fetch(`${MAILPIT_URL}/api/v1/search?${search}`);
      const { messages } = (await res.json()) as { messages: MailpitSummary[] };
      const found = messages.find((m) => Date.parse(m.Created) >= after && (!subject || subject.test(m.Subject)));
      if (found) {
        const full = (await (await fetch(`${MAILPIT_URL}/api/v1/message/${found.ID}`)).json()) as { Text: string; HTML: string };
        return { to, subject: found.Subject, text: full.Text, html: full.HTML };
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`No mail to ${to}${subject ? ` matching ${subject}` : ""} within 15 s`);
  },
};

const notYet: Mailbox = {
  clear: async () => {},
  latest: async () => {
    throw new Error("Reading the Worker's mail comes with the auth port");
  },
};

export const mailbox: Mailbox = TARGET === "python" ? mailpit : notYet;

/** The six-digit code in a login or OTP mail. */
export function otpOf(mail: Mail): string {
  const code = /\b(\d{6})\b/.exec(mail.text)?.[1];
  if (!code) throw new Error(`No six-digit code in "${mail.subject}"`);
  return code;
}

/** The last path segment of the first link containing `marker`, e.g. a verification token. */
export function linkTokenOf(mail: Mail, marker: string): string {
  const link = [...mail.html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]!).find((href) => href.includes(marker));
  if (!link) throw new Error(`No ${marker} link in "${mail.subject}"`);
  return decodeURIComponent(link.slice(link.lastIndexOf("/") + 1));
}

/** A mail as its golden file records it: codes and tokens replaced, whitespace collapsed. */
export function mailContract(mail: Mail) {
  return {
    subject: mail.subject,
    text: mail.text
      .replace(/\b\d{6}\b/g, "<otp>")
      .replace(/\b(\d) (\d) (\d) (\d) (\d) (\d)\b/g, "<otp spaced>")
      .replace(/\s+/g, " ")
      .trim(),
    links: [...mail.html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]!),
  };
}
