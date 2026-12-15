import { MAILPIT_URL, TARGET } from "./config.ts";

import { explorer } from "./explorer.ts";

// Where each API's mail can be read back. The Python API sends SMTP to Mailpit. The Worker
// sends through the Email Service binding, which `wrangler dev` keeps in memory and lists on
// its local explorer API. That copy has only the HTML, so the suite relays it to Mailpit and
// reads it back: Mailpit then derives the plain text the same way for both APIs.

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

type SentMail = { messageId: string; from: string; to: string[]; subject: string; sentAt: string };

/** The mail the Worker has sent this dev session, newest first. */
async function workerSent(): Promise<SentMail[]> {
  const all: SentMail[] = [];
  let cursor = "";
  for (;;) {
    const page = await explorer<SentMail[]>(`/local/email/sending?per_page=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    all.push(...page.result);
    cursor = page.result_info?.cursor ?? "";
    if (!page.result_info?.has_more || !cursor) break;
  }
  return all.sort((a, b) => Date.parse(b.sentAt) - Date.parse(a.sentAt));
}

// wrangler dev cannot delete its sent mail, so clear() remembers what was there.
const cleared = new Set<string>();
// The Mailpit copy of each relayed mail, by the Worker's Message-ID.
const relayed = new Map<string, string>();

async function relay(sent: SentMail): Promise<string> {
  const known = relayed.get(sent.messageId);
  if (known) return known;
  const { result } = await explorer<SentMail & { html: string }>(`/local/email/sending?email_id=${encodeURIComponent(sent.messageId)}`);
  const res = await fetch(`${MAILPIT_URL}/api/v1/send`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ From: { Email: result.from }, To: result.to.map((Email) => ({ Email })), Subject: result.subject, HTML: result.html }),
  });
  if (!res.ok) throw new Error(`Mailpit at ${MAILPIT_URL} answered ${res.status}`);
  const { ID } = (await res.json()) as { ID: string };
  relayed.set(sent.messageId, ID);
  return ID;
}

const worker: Mailbox = {
  async clear() {
    for (const sent of await workerSent()) cleared.add(sent.messageId);
    await mailpit.clear();
    relayed.clear();
  },

  async ids(to) {
    return (await workerSent()).filter((m) => m.to.includes(to) && !cleared.has(m.messageId)).map((m) => m.messageId);
  },

  async latest(to, { subject, after = 0, skip = [] } = {}) {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const found = (await workerSent()).find(
        (m) => m.to.includes(to) && !cleared.has(m.messageId) && Date.parse(m.sentAt) >= after && !skip.includes(m.messageId) && (!subject || subject.test(m.subject)),
      );
      if (found) {
        const full = await mailpitMessage(await relay(found));
        return { id: found.messageId, to, subject: found.subject, text: full.Text, html: full.HTML };
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`No mail to ${to}${subject ? ` matching ${subject}` : ""} within 15 s`);
  },
};

export const mailbox: Mailbox = TARGET === "python" ? mailpit : worker;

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
