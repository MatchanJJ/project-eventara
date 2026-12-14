/** The allowlist from server/app/core/sanitize.py, shared by every candidate. */
export const ALLOWED_TAGS = [
  "a", "b", "blockquote", "br", "caption", "code", "del", "em", "h1", "h2", "h3", "h4", "h5", "h6",
  "hr", "i", "img", "li", "ol", "p", "pre", "s", "strong", "sub", "sup", "table", "tbody", "td", "th",
  "thead", "tr", "u", "ul",
] as const;

export const ALLOWED_ATTRIBUTES: Record<string, readonly string[]> = {
  a: ["href", "title", "target"],
  img: ["src", "alt", "title", "width", "height"],
  td: ["colspan", "rowspan"],
  th: ["colspan", "rowspan", "scope"],
  "*": ["class"],
};

export const LINK_REL = "noopener noreferrer";

/** ammonia's (nh3's) default URL schemes. Relative URLs are allowed too. */
export const ALLOWED_SCHEMES = [
  "bitcoin", "ftp", "ftps", "geo", "http", "https", "im", "irc", "ircs", "magnet", "mailto", "mms", "mx",
  "news", "nntp", "openpgp4fpr", "sip", "sms", "smsto", "ssh", "tel", "url", "webcal", "wtai", "xmpp",
] as const;

/** Tags whose content is dropped along with them (ammonia drops script and style content). */
export const DROP_WITH_CONTENT = ["script", "style"] as const;

export function attributeAllowed(tag: string, name: string): boolean {
  return (ALLOWED_ATTRIBUTES[tag]?.includes(name) ?? false) || (ALLOWED_ATTRIBUTES["*"]?.includes(name) ?? false);
}

/** True when a URL is relative or uses an allowed scheme, judged as a browser would read it. */
export function urlAllowed(raw: string): boolean {
  // Browsers drop ASCII tab/newline anywhere and trim C0 controls and spaces before parsing a URL.
  const url = raw.replace(/[\t\n\r]/g, "").replace(/^[\u0000- ]+/, "");
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(url);
  if (!scheme) return true; // relative, protocol-relative or fragment
  return (ALLOWED_SCHEMES as readonly string[]).includes(scheme[1]!.toLowerCase());
}
