import * as htmlRewriter from "./html-rewriter";
import * as jsXss from "./js-xss";
import * as sanitizeHtmlLib from "./sanitize-html";

type Candidate = { sanitizeHtml(v: string): string | Promise<string>; stripHtml(v: string): string | Promise<string> };

export const candidates: Record<string, Candidate> = {
  "sanitize-html": sanitizeHtmlLib,
  xss: jsXss,
  "html-rewriter": htmlRewriter,
};

/** The pick from this spike (see RESULTS.md). */
export const PICK = "sanitize-html";
export const { sanitizeHtml, stripHtml } = sanitizeHtmlLib;
