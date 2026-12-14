import sanitizeHtmlLib from "sanitize-html";
import { ALLOWED_ATTRIBUTES, ALLOWED_SCHEMES, ALLOWED_TAGS, DROP_WITH_CONTENT, LINK_REL } from "./policy";

const NON_TEXT_TAGS = [...DROP_WITH_CONTENT, "textarea", "option", "noscript"];

const attributes: Record<string, string[]> = Object.fromEntries(Object.entries(ALLOWED_ATTRIBUTES).map(([k, v]) => [k, [...v]]));
// transformTags runs before the attribute filter, so `rel` must pass it; the transform overwrites any rel sent in.
attributes.a = [...(attributes.a ?? []), "rel"];

/** Candidate 1: sanitize-html (htmlparser2-based, pure JS). */
export function sanitizeHtml(value: string): string {
  return sanitizeHtmlLib(value, {
    allowedTags: [...ALLOWED_TAGS],
    allowedAttributes: attributes,
    allowedSchemes: [...ALLOWED_SCHEMES],
    allowedSchemesAppliedToAttributes: ["href", "src"],
    allowProtocolRelative: true,
    nonTextTags: NON_TEXT_TAGS,
    transformTags: {
      a: (tagName, attribs) => ({ tagName, attribs: { ...attribs, rel: LINK_REL } }),
    },
  });
}

export function stripHtml(value: string): string {
  return sanitizeHtmlLib(value, { allowedTags: [], allowedAttributes: {}, nonTextTags: NON_TEXT_TAGS });
}
