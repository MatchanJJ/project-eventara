import { MAILPIT_URL, TARGET } from "./config.ts";

// Where each API's mail can be read back. The Python API sends SMTP to Mailpit; the Worker
// will send through the Email Service binding, which `wrangler dev` writes to files, and its
// reader comes with the auth port (step 5).

export type Mail = { id: string; to: string; subject: string; text: string; html: string };

export type MailQuery = {
  subject?: RegExp;
  /** Ignore mail that arrived before this time (ms since the epoch). */
  after?: number;
  /** Ignore these mails: the ids() of an address before the request that sends a new one. */
  skip?: string[];
};

export interface Mailbox {
  clear(): Promise<void>;
  /** The ids of the mail to an address so far, to skip in latest(). */
  ids(to: string): Promise<string[]>;
  /** The newest mail to an address, waiting for it to arrive. */
  latest(to: string, query?: MailQuery): Promise<Mail>;
}

type MailpitSummary = { ID: string; Subject: string; Created: string; To: { Address: string }[] };

/** Mail to an address in Mailpit, newest first. */
async function mailpitSearch(to: string): Promise<MailpitSummary[]> {
  const search = new URLSearchParams({ query: `to:"${to}"` });
  const res = await fetch(`${MAILPIT_URL}/api/v1/search?${search}`);
  if (!res.ok) throw new Error(`Mailpit at ${MAILPIT_URL} answered ${res.status}`);
  return ((await res.json()) as { messages: MailpitSummary[] }).messages;
}

async function mailpitMessage(id: string): Promise<{ Text: string; HTML: string }> {
  const res = await fetch(`${MAILPIT_URL}/api/v1/message/${id}`);
  if (!res.ok) throw new Error(`Mailpit at ${MAILPIT_URL} answered ${res.status}`);
  return (await res.json()) as { Text: string; HTML: string };
}

const mailpit: Mailbox = {
  async clear() {
    const res = await fetch(`${MAILPIT_URL}/api/v1/messages`, { method: "DELETE" });
    if (!res.ok) throw new Error(`Mailpit at ${MAILPIT_URL} answered ${res.status}`);
  },

  async ids(to) {
    return (await mailpitSearch(to)).map((m) => m.ID);
  },

  async latest(to, { subject, after = 0, skip = [] } = {}) {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const messages = await mailpitSearch(to);
      const found = messages.find((m) => Date.parse(m.Created) >= after && !skip.includes(m.ID) && (!subject || subject.test(m.Subject)));
      if (found) {
        const full = await mailpitMessage(found.ID);
        return { id: found.ID, to, subject: found.Subject, text: full.Text, html: full.HTML };
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`No mail to ${to}${subject ? ` matching ${subject}` : ""} within 15 s`);
  },
};

const notYet: Mailbox = {
  clear: async () => {},
  ids: async () => [],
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
