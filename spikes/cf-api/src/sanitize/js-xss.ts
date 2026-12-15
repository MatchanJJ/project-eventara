import * as xssModule from "xss";
import { ALLOWED_ATTRIBUTES, ALLOWED_TAGS, DROP_WITH_CONTENT, LINK_REL, attributeAllowed, urlAllowed } from "./policy";

// xss is CommonJS: under the Workers bundler its exports sit on `default`.
type XssModule = typeof xssModule;
const { FilterXSS, escapeAttrValue, safeAttrValue } = ((xssModule as unknown as { default?: XssModule }).default ?? xssModule) as XssModule;

const whiteList: Record<string, string[]> = {};
for (const tag of ALLOWED_TAGS) whiteList[tag] = [...(ALLOWED_ATTRIBUTES[tag] ?? []), ...(ALLOWED_ATTRIBUTES["*"] ?? [])];

const sanitizer = new FilterXSS({
  whiteList,
  stripIgnoreTag: true, // drop disallowed tags (keep their text) instead of escaping them
  stripIgnoreTagBody: [...DROP_WITH_CONTENT],
  allowCommentTag: false,
  css: false,
  onTagAttr(tag, name, value) {
    if (!attributeAllowed(tag, name)) return "";
    if ((name === "href" || name === "src") && !urlAllowed(value)) return "";
    return `${name}="${escapeAttrValue(safeAttrValue(tag, name, value, false as never))}"`;
  },
});

/** Candidate 2: js-xss (regex tokenizer, pure JS, no DOM). */
export function sanitizeHtml(value: string): string {
  // Add rel to every <a>, as nh3's link_rel does. `rel` is not allowlisted, so filtered output has none yet.
  return sanitizer.process(value).replace(/<a\b([^>]*)>/gi, `<a$1 rel="${LINK_REL}">`);
}

const stripper = new FilterXSS({ whiteList: {}, stripIgnoreTag: true, stripIgnoreTagBody: [...DROP_WITH_CONTENT], allowCommentTag: false });

export function stripHtml(value: string): string {
  return stripper.process(value);
}
