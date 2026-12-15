import { parseFragment, serialize, type DefaultTreeAdapterMap } from "parse5";
import { ALLOWED_TAGS, attributeAllowed, urlAllowed } from "../src/sanitize/policy";

type Node = DefaultTreeAdapterMap["node"];
const HTML_NS = "http://www.w3.org/1999/xhtml";
const allowed = new Set<string>(ALLOWED_TAGS);

/**
 * Parses sanitizer output the way a browser does (parse5 follows the HTML spec)
 * and lists anything outside the policy: a tag, an attribute, or a URL scheme.
 * An empty list means the output is safe to put in the page.
 */
export function policyViolations(html: string): string[] {
  const problems: string[] = [];
  const walk = (node: Node) => {
    if ("tagName" in node) {
      if (node.namespaceURI !== HTML_NS || !allowed.has(node.tagName)) problems.push(`tag <${node.tagName}>`);
      for (const { name, value } of node.attrs) {
        const ok = attributeAllowed(node.tagName, name) || (node.tagName === "a" && name === "rel");
        if (!ok) problems.push(`attribute ${node.tagName}[${name}]`);
        else if ((name === "href" || name === "src") && !urlAllowed(value)) problems.push(`url ${node.tagName}[${name}=${value}]`);
      }
    }
    if ("childNodes" in node) node.childNodes.forEach(walk);
    if ("content" in node && node.content) walk(node.content as Node);
  };
  walk(parseFragment(html) as Node);
  return problems;
}

/** The same markup up to quoting, entity spelling and implied end tags. */
export function normalize(html: string): string {
  return serialize(parseFragment(html));
}
