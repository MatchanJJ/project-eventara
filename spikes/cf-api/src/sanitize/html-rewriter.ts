import { ALLOWED_TAGS, DROP_WITH_CONTENT, LINK_REL, attributeAllowed, urlAllowed } from "./policy";

const allowed = new Set<string>(ALLOWED_TAGS);
const dropWithContent = new Set<string>([...DROP_WITH_CONTENT, "template", "noscript", "iframe", "object", "svg", "math", "title"]);

/** Escapes < and > in a text chunk. The chunk is already entity-encoded source, so & is left alone. */
const escapeText = (text: string) => text.replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * Candidate 3: the Workers runtime's own HTMLRewriter (lol-html, native, no
 * bundle cost). It is a streaming rewriter, not a tree builder: it can't
 * close tags the input left open.
 */
async function rewrite(value: string, keepTag: (tag: string) => boolean): Promise<string> {
  const rewriter = new HTMLRewriter()
    .on("*", {
      element(el) {
        const tag = el.tagName.toLowerCase();
        if (dropWithContent.has(tag)) return void el.remove();
        if (!keepTag(tag)) return void el.removeAndKeepContent();
        for (const [name = "", val = ""] of [...el.attributes]) {
          const keep = attributeAllowed(tag, name) && (!(name === "href" || name === "src") || urlAllowed(decodeEntities(val)));
          if (!keep) el.removeAttribute(name);
        }
        if (tag === "a") el.setAttribute("rel", LINK_REL);
      },
    })
    // Document-level handlers see every comment and text chunk, inside elements too.
    .onDocument({
      comments(c) {
        c.remove();
      },
      text(t) {
        if (t.text) t.replace(escapeText(t.text), { html: true });
      },
    });
  return rewriter.transform(new Response(value, { headers: { "content-type": "text/html" } })).text();
}

export function sanitizeHtml(value: string): Promise<string> {
  return rewrite(value, (tag) => allowed.has(tag));
}

export function stripHtml(value: string): Promise<string> {
  return rewrite(value, () => false);
}

/** Attribute values reach the handler still entity-encoded; decode the forms that can hide a scheme. */
function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);?/gi, (_, h: string) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&#(\d+);?/g, (_, d: string) => String.fromCodePoint(Number.parseInt(d, 10)))
    .replace(/&(tab|newline|colon);?/gi, (_, n: string) => ({ tab: "\t", newline: "\n", colon: ":" })[n.toLowerCase()] ?? "");
}
