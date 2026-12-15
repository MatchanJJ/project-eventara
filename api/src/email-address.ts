// pydantic's EmailStr, as the Python API runs it: pydantic.networks.validate_email around
// email-validator 2.3.0's validate_email(email, check_deliverability=False), with its defaults
// (internationalized addresses allowed; quoted local parts, IP literals and display names
// refused; special-use domains such as .test and .invalid refused). The messages are
// email-validator's, since the API returns them in its 422s.
//
// ASCII addresses follow email-validator exactly. For internationalized domains, IDNA goes
// through the URL parser (UTS #46, as browsers do) where email-validator uses the idna package
// (IDNA 2008): the two can disagree on rare code points.

export type EmailCheck = { ok: true; email: string; localPart: string } | { ok: false; reason: string };

class EmailSyntaxError extends Error {}

const MAX_EMAIL_LENGTH = 2048; // pydantic's limit before email-validator runs
const EMAIL_MAX_LENGTH = 254;
const DOMAIN_MAX_LENGTH = 253;
const DNS_LABEL_LENGTH_LIMIT = 63;

const ATEXT = "a-zA-Z0-9_!#\\$%&'\\*\\+\\-/=\\?\\^`\\{\\|\\}~";
const ATEXT_RE = new RegExp(`^[.${ATEXT}]$`);
const DOT_ATOM_TEXT = new RegExp(`^[${ATEXT}]+(?:\\.[${ATEXT}]+)*$`);
const ATEXT_INTL = `${ATEXT}\\u{80}-\\u{10FFFF}`;
const ATEXT_INTL_DOT_RE = new RegExp(`^[.${ATEXT_INTL}]$`, "u");
const DOT_ATOM_TEXT_INTL = new RegExp(`^[${ATEXT_INTL}]+(?:\\.[${ATEXT_INTL}]+)*$`, "u");
const ATEXT_HOSTNAME_INTL = /^[a-zA-Z0-9\-.\u{80}-\u{10FFFF}]$/u;
const HOSTNAME_LABEL = "(?:(?:[a-zA-Z0-9][a-zA-Z0-9\\-]*)?[a-zA-Z0-9])";
const DOT_ATOM_TEXT_HOSTNAME = new RegExp(`^${HOSTNAME_LABEL}(?:\\.${HOSTNAME_LABEL})*$`);
const DOMAIN_NAME_REGEX = /[A-Za-z]$/;
const QTEXT_INTL = /^[\u{20}-\u{7E}\u{80}-\u{10FFFF}]$/u;

/** A domain's IDNA ASCII form, as the URL parser makes it, or "" when it refuses the domain. */
function domainToASCII(domain: string): string {
  try {
    return new URL(`http://${domain}/`).hostname;
  } catch {
    return "";
  }
}

/** Punycode (RFC 3492) decoding of one label's part after "xn--". */
function punycodeDecode(input: string): string {
  const base = 36, tMin = 1, tMax = 26, skew = 38, damp = 700;
  const output: number[] = [];
  let n = 128, i = 0, bias = 72;
  const basic = input.lastIndexOf("-");
  for (let j = 0; j < Math.max(basic, 0); j++) output.push(input.charCodeAt(j));
  const digit = (c: number) => (c - 48 < 10 ? c - 22 : c - 65 < 26 ? c - 65 : c - 97 < 26 ? c - 97 : base);
  const adapt = (delta: number, points: number, first: boolean) => {
    let k = 0;
    delta = first ? Math.floor(delta / damp) : delta >> 1;
    delta += Math.floor(delta / points);
    for (; delta > ((base - tMin) * tMax) >> 1; k += base) delta = Math.floor(delta / (base - tMin));
    return Math.floor(k + ((base - tMin + 1) * delta) / (delta + skew));
  };
  for (let index = basic > 0 ? basic + 1 : 0; index < input.length; ) {
    const oldi = i;
    for (let w = 1, k = base; ; k += base) {
      const d = digit(input.charCodeAt(index++));
      if (d >= base) throw new Error("bad input");
      i += d * w;
      const t = k <= bias ? tMin : k >= bias + tMax ? tMax : k - bias;
      if (d < t) break;
      w *= base - t;
    }
    bias = adapt(i - oldi, output.length + 1, oldi === 0);
    n += Math.floor(i / (output.length + 1));
    i %= output.length + 1;
    output.splice(i++, 0, n);
  }
  return String.fromCodePoint(...output);
}

function domainToUnicode(ascii: string): string {
  return ascii
    .split(".")
    .map((label) => (label.toLowerCase().startsWith("xn--") ? punycodeDecode(label.slice(4)) : label))
    .join(".");
}

const SPECIAL_USE_DOMAIN_NAMES = ["arpa", "invalid", "local", "localhost", "onion", "test"];
const CASE_INSENSITIVE_MAILBOX_NAMES = ["info", "marketing", "sales", "support", "abuse", "noc", "security", "postmaster", "hostmaster", "usenet", "news", "webmaster", "www", "uucp", "ftp"];

/** Unicode names for the characters the messages most often show; others print as U+XXXX. */
const CHARACTER_NAMES: Record<string, string> = {
  " ": "SPACE",
  "\u00a0": "NO-BREAK SPACE",
  "\u00ad": "SOFT HYPHEN",
  "\u200b": "ZERO WIDTH SPACE",
  "\u200c": "ZERO WIDTH NON-JOINER",
  "\u200d": "ZERO WIDTH JOINER",
  "\u2028": "LINE SEPARATOR",
  "\u2029": "PARAGRAPH SEPARATOR",
  "\u3000": "IDEOGRAPHIC SPACE",
  "\ufeff": "ZERO WIDTH NO-BREAK SPACE",
};

const isVisible = (c: string) => /^[\p{L}\p{N}\p{P}\p{S}]$/u.test(c);

/** Python's repr() of a one-character string. */
const pyRepr = (c: string) => (c === "'" ? `"'"` : `'${c}'`);

function safeCharacterDisplay(c: string): string {
  if (c === "\\") return `"\\"`;
  if (isVisible(c)) return pyRepr(c);
  const code = c.codePointAt(0)!;
  return CHARACTER_NAMES[c] ?? `U+${code.toString(16).toUpperCase().padStart(code < 0xffff ? 4 : 8, "0")}`;
}

/** The distinct offending characters, displayed and sorted, as email-validator lists them. */
const badChars = (text: string, isBad: (c: string) => boolean) => [...new Set([...text].filter(isBad).map(safeCharacterDisplay))].sort();

function lengthReason(text: string, limit: number) {
  const diff = [...text].length - limit;
  return `(${diff} character${diff > 1 ? "s" : ""} too many)`;
}

function splitEmail(email: string): { displayName: string | null; local: string; domain: string; quoted: boolean } {
  const splitAtUnquoted = (text: string, specials: string[]): [string, string] => {
    let insideQuote = false;
    let escaped = false;
    let left = "";
    const chars = [...text];
    for (let i = 0; i < chars.length; i++) {
      const c = chars[i]!;
      if (chars.slice(i).join("").normalize("NFC")[0] !== c[0]) left += c;
      else if (insideQuote) {
        left += c;
        if (c === "\\" && !escaped) escaped = true;
        else if (c === '"' && !escaped) {
          insideQuote = false;
          escaped = false;
        } else escaped = false;
      } else if (c === '"') {
        left += c;
        insideQuote = true;
      } else if (specials.includes(c)) break;
      else left += c;
    }
    if (left.length === text.length) {
      if (text.includes("＠")) throw new EmailSyntaxError('The email address has the "full-width" at-sign (@) character instead of a regular at-sign.');
      if (text.includes("﹫")) throw new EmailSyntaxError('The email address has the "small commercial at" character instead of a regular at-sign.');
      throw new EmailSyntaxError("An email address must have an @-sign.");
    }
    return [left, text.slice(left.length)];
  };

  const unquote = (text: string): [string, boolean] => {
    let quoted = false;
    let escaped = false;
    let value = "";
    const chars = [...text];
    for (let i = 0; i < chars.length; i++) {
      const c = chars[i]!;
      if (quoted) {
        if (escaped) {
          value += c;
          escaped = false;
        } else if (c === "\\") escaped = true;
        else if (c === '"') {
          if (i !== chars.length - 1) {
            throw new EmailSyntaxError(`Extra character(s) found after close quote: ${chars.slice(i + 1).map(safeCharacterDisplay).join(", ")}`);
          }
          break;
        } else value += c;
      } else if (i === 0 && c === '"') quoted = true;
      else value += c;
    }
    return [value, quoted];
  };

  let [left, right] = splitAtUnquoted(email, ["@", "<"]);
  let displayName: string | null = null;
  let local: string;
  let domain: string;
  if (right.startsWith("<")) {
    left = left.replace(/\s+$/u, "");
    const [name, nameQuoted] = unquote(left);
    if (!nameQuoted) {
      const bad = badChars(name, (c) => (!ATEXT_RE.test(c) && c !== " ") || c === ".");
      if (bad.length) throw new EmailSyntaxError(`The display name contains invalid characters when not quoted: ${bad.join(", ")}.`);
    }
    checkUnsafeChars(name, true);
    if (!right.includes(">")) throw new EmailSyntaxError("An open angle bracket at the start of the email address has to be followed by a close angle bracket at the end.");
    right = right.replace(/ +$/, "");
    if (!right.endsWith(">")) throw new EmailSyntaxError("There can't be anything after the email address.");
    const addrSpec = right.slice(1).replace(/>+$/, "");
    [local, domain] = splitAtUnquoted(addrSpec, ["@"]);
    displayName = name;
  } else {
    [local, domain] = [left, right];
  }
  if (domain.startsWith("@")) domain = domain.slice(1);
  const [unquoted, quoted] = unquote(local);
  return { displayName, local: unquoted, domain, quoted };
}

function checkUnsafeChars(text: string, allowSpace = false) {
  const bad = new Set<string>();
  [...text].forEach((c, i) => {
    if (/^[\p{L}\p{N}\p{P}\p{S}]$/u.test(c)) return;
    if (/^\p{M}$/u.test(c)) {
      if (i === 0) bad.add(c);
    } else if (/^\p{Zs}$/u.test(c)) {
      if (!allowSpace) bad.add(c);
    } else bad.add(c);
  });
  if (bad.size) {
    throw new EmailSyntaxError(`The email address contains unsafe characters: ${[...bad].sort().map(safeCharacterDisplay).join(", ")}.`);
  }
}

function checkDotAtom(label: string, startDescr: string, endDescr: string, isHostname: boolean) {
  if (label.endsWith(".")) throw new EmailSyntaxError(endDescr.replace("{}", "period"));
  if (label.startsWith(".")) throw new EmailSyntaxError(startDescr.replace("{}", "period"));
  if (label.includes("..")) throw new EmailSyntaxError("An email address cannot have two periods in a row.");
  if (isHostname) {
    if (label.endsWith("-")) throw new EmailSyntaxError(endDescr.replace("{}", "hyphen"));
    if (label.startsWith("-")) throw new EmailSyntaxError(startDescr.replace("{}", "hyphen"));
    if (label.includes(".-") || label.includes("-.")) throw new EmailSyntaxError("An email address cannot have a period and a hyphen next to each other.");
  }
}

function validateLocalPart(local: string, quoted: boolean): { local: string; ascii: string | null; smtputf8: boolean } {
  if (local.length === 0) throw new EmailSyntaxError("There must be something before the @-sign.");
  if (DOT_ATOM_TEXT.test(local)) return { local, ascii: local, smtputf8: false };

  let valid: "dot-atom" | "quoted" | null = null;
  let smtputf8 = false;
  if (DOT_ATOM_TEXT_INTL.test(local)) {
    valid = "dot-atom";
    smtputf8 = true;
  } else if (quoted) {
    const bad = badChars(local, (c) => !QTEXT_INTL.test(c));
    if (bad.length) throw new EmailSyntaxError(`The email address contains invalid characters in quotes before the @-sign: ${bad.join(", ")}.`);
    if ([...local].some((c) => c.codePointAt(0)! < 32 || c.codePointAt(0)! > 126)) smtputf8 = true;
    valid = "quoted";
  }
  if (valid) {
    checkUnsafeChars(local, valid === "quoted");
    if (valid === "quoted") local = `"${local.replace(/(["\\])/g, "\\$1")}"`;
    return { local, ascii: smtputf8 ? null : local, smtputf8 };
  }

  const bad = badChars(local, (c) => !ATEXT_INTL_DOT_RE.test(c));
  if (bad.length) throw new EmailSyntaxError(`The email address contains invalid characters before the @-sign: ${bad.join(", ")}.`);
  checkDotAtom(local, "An email address cannot start with a {}.", "An email address cannot have a {} immediately before the @-sign.", false);
  throw new EmailSyntaxError("The email address contains invalid characters before the @-sign.");
}

function validateDomainName(domain: string): { ascii: string; domain: string } {
  let bad = badChars(domain, (c) => !ATEXT_HOSTNAME_INTL.test(c));
  if (bad.length) throw new EmailSyntaxError(`The part after the @-sign contains invalid characters: ${bad.join(", ")}.`);
  checkUnsafeChars(domain);

  const original = domain;
  // idna.uts46_remap: for ASCII this is lowercasing; Unicode is mapped by the URL parser below.
  domain = /^[\x00-\x7f]*$/.test(domain) ? domain.toLowerCase() : domain.normalize("NFC").toLowerCase();

  bad = badChars(domain, (c) => !ATEXT_HOSTNAME_INTL.test(c));
  if (bad.length) throw new EmailSyntaxError(`The part after the @-sign contains invalid characters after Unicode normalization: ${bad.join(", ")}.`);
  checkDotAtom(domain, "An email address cannot have a {} immediately after the @-sign.", "An email address cannot end with a {}.", true);
  for (const label of domain.split(".")) {
    if (/^(?!xn)..--/i.test(label)) {
      throw new EmailSyntaxError("An email address cannot have two letters followed by two dashes immediately after the @-sign or after a period, except Punycode.");
    }
  }

  let ascii: string;
  if (DOT_ATOM_TEXT_HOSTNAME.test(domain)) ascii = domain;
  else {
    ascii = domainToASCII(domain);
    if (!ascii) throw new EmailSyntaxError("The part after the @-sign is invalid (Codepoint not allowed).");
    if (!DOT_ATOM_TEXT_HOSTNAME.test(ascii)) throw new EmailSyntaxError("The email address contains invalid characters after the @-sign after IDNA encoding.");
  }

  if (ascii.length > DOMAIN_MAX_LENGTH) {
    if (ascii === original) throw new EmailSyntaxError(`The email address is too long after the @-sign ${lengthReason(ascii, DOMAIN_MAX_LENGTH)}.`);
    const diff = ascii.length - DOMAIN_MAX_LENGTH;
    throw new EmailSyntaxError(`The email address is too long after the @-sign (${diff} byte${diff === 1 ? "" : "s"} too many after IDNA encoding).`);
  }
  for (const label of ascii.split(".")) {
    if (label.length > DNS_LABEL_LENGTH_LIMIT) {
      throw new EmailSyntaxError(`After the @-sign, periods cannot be separated by so many characters ${lengthReason(label, DNS_LABEL_LENGTH_LIMIT)}.`);
    }
  }
  if (!ascii.includes(".")) throw new EmailSyntaxError("The part after the @-sign is not valid. It should have a period.");
  if (!DOMAIN_NAME_REGEX.test(ascii)) throw new EmailSyntaxError("The part after the @-sign is not valid. It is not within a valid top-level domain.");
  for (const special of SPECIAL_USE_DOMAIN_NAMES) {
    if (ascii === special || ascii.endsWith(`.${special}`)) {
      throw new EmailSyntaxError("The part after the @-sign is a special-use or reserved name that cannot be used with email.");
    }
  }
  const unicode = ascii.includes("xn--") ? domainToUnicode(ascii) : ascii;
  bad = badChars(unicode, (c) => !ATEXT_HOSTNAME_INTL.test(c));
  if (bad.length) throw new EmailSyntaxError(`The part after the @-sign contains invalid characters: ${bad.join(", ")}.`);
  checkUnsafeChars(unicode);
  return { ascii, domain: unicode };
}

function validateLength(addresses: [string, string | null][]) {
  for (const [address, label] of addresses) {
    const bytes = new TextEncoder().encode(address).length;
    const chars = [...address].length;
    const diff = bytes - EMAIL_MAX_LENGTH;
    if (diff <= 0) continue;
    const s = diff > 1 ? "s" : "";
    let reason: string;
    if (label === null && chars === bytes) reason = lengthReason(address, EMAIL_MAX_LENGTH);
    else if (label === null) {
      const widest = Math.max(...[...address].map((c) => new TextEncoder().encode(c).length));
      const mchars = Math.max(1, Math.floor(diff / widest));
      reason = mchars === diff ? `(${diff} character${s} too many)` : `(${mchars}-${diff} character${s} too many)`;
    } else reason = `${label} (${diff} byte${s} too many)`;
    throw new EmailSyntaxError(`The email address is too long ${reason}.`);
  }
}

function emailValidator(email: string): { normalized: string; localPart: string } {
  const split = splitEmail(email);
  const original = `${split.quoted ? `"${split.local}"` : split.local}@${split.domain}`;

  const localInfo = validateLocalPart(split.local, split.quoted);
  let local = localInfo.local;
  let asciiLocal = localInfo.ascii;
  const normalizedLocal = local.normalize("NFC");
  if (normalizedLocal !== local) {
    try {
      validateLocalPart(normalizedLocal, split.quoted);
    } catch (err) {
      throw new EmailSyntaxError(`After Unicode normalization: ${(err as Error).message}`);
    }
    local = normalizedLocal;
  }
  if (split.quoted) throw new EmailSyntaxError("Quoting the part before the @-sign is not allowed here.");
  if (asciiLocal !== null && CASE_INSENSITIVE_MAILBOX_NAMES.includes(asciiLocal.toLowerCase())) {
    asciiLocal = asciiLocal.toLowerCase();
    local = local.toLowerCase();
  }

  if (split.domain.length === 0) throw new EmailSyntaxError("There must be something after the @-sign.");
  if (split.domain.startsWith("[") && split.domain.endsWith("]")) {
    throw new EmailSyntaxError("A bracketed IP address after the @-sign is not allowed here.");
  }
  const domain = validateDomainName(split.domain);
  const normalized = `${local}@${domain.domain}`;
  validateLength([
    [original, null],
    [normalized, "after normalization"],
    [`${asciiLocal ?? local}@${domain.ascii}`, "when the part after the @-sign is converted to IDNA ASCII"],
  ]);
  if (split.displayName !== null) throw new EmailSyntaxError("A display name and angle brackets around the email address are not permitted here.");
  return { normalized, localPart: local };
}

// pydantic's pattern for "Display Name <address>": the address inside the brackets is validated.
const NAME_CHARS = "[\\p{L}\\p{N}_!#$%&'*+\\-/=?^`{|}~]";
const PRETTY_EMAIL = new RegExp(`^\\s*(?:((?:${NAME_CHARS}+\\s+)*${NAME_CHARS}+)|"((?:[^"]|")+)")?\\s*<(.+)>\\s*$`, "u");

export function validateEmail(value: string): EmailCheck {
  if (value.length > MAX_EMAIL_LENGTH) return { ok: false, reason: `Length must not exceed ${MAX_EMAIL_LENGTH} characters` };
  const pretty = PRETTY_EMAIL.exec(value);
  const address = (pretty ? pretty[3]! : value).trim();
  try {
    const { normalized, localPart } = emailValidator(address);
    return { ok: true, email: normalized, localPart };
  } catch (err) {
    if (err instanceof EmailSyntaxError) return { ok: false, reason: err.message };
    throw err;
  }
}
