import { BASE_URL } from "./config.ts";

export type Cookie = { name: string; value: string; attributes: Record<string, string | true> };

export type Reply = {
  status: number;
  headers: Record<string, string | Cookie[]>;
  body: unknown;
};

/**
 * A Set-Cookie header as a browser reads it: attribute names are case-insensitive and
 * unordered, and so is SameSite's value, so those are lowercased and sorted.
 */
export function parseCookie(header: string): Cookie {
  const [pair = "", ...parts] = header.split(";").map((part) => part.trim());
  const eq = pair.indexOf("=");
  const attributes: Cookie["attributes"] = {};
  for (const part of parts.filter(Boolean)) {
    const at = part.indexOf("=");
    const name = (at < 0 ? part : part.slice(0, at)).toLowerCase();
    const value = at < 0 ? true : part.slice(at + 1);
    attributes[name] = name === "samesite" && typeof value === "string" ? value.toLowerCase() : value;
  }
  const sorted = Object.fromEntries(Object.entries(attributes).sort(([a], [b]) => a.localeCompare(b)));
  return { name: pair.slice(0, eq), value: pair.slice(eq + 1), attributes: sorted };
}

export type CallOptions = {
  /** Sent as JSON. */
  json?: unknown;
  /** Sent as Authorization: Bearer <token>. */
  token?: string;
  headers?: Record<string, string>;
  /** More response headers to record, beyond the ones every contract includes. */
  capture?: string[];
};

/** The response headers that are part of the contract. Others (date, server, length) are not. */
const CONTRACT_HEADERS = ["content-type", "allow", "location", "www-authenticate"];

export async function call(method: string, path: string, options: CallOptions = {}): Promise<Reply> {
  const headers: Record<string, string> = { ...options.headers };
  if (options.json !== undefined) headers["content-type"] ??= "application/json";
  if (options.token) headers.authorization = `Bearer ${options.token}`;

  const res = await fetch(BASE_URL + path, {
    method,
    headers,
    body: options.json === undefined ? undefined : JSON.stringify(options.json),
    redirect: "manual",
  });

  const picked: Reply["headers"] = {};
  for (const name of [...CONTRACT_HEADERS, ...(options.capture ?? [])]) {
    const value = res.headers.get(name);
    if (value !== null) picked[name] = value;
  }
  const cookies = res.headers.getSetCookie();
  if (cookies.length) picked["set-cookie"] = cookies.map(parseCookie);

  const text = await res.text();
  let body: unknown = text;
  if (text && (res.headers.get("content-type") ?? "").includes("json")) body = JSON.parse(text);
  return { status: res.status, headers: picked, body: text === "" ? null : body };
}
