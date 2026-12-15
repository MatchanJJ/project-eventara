import { FIXTURE_NAMES } from "./fixtures.ts";

// A golden file pins a response's shape and its fixed values. Values that change on every
// run are replaced with placeholders that keep their format:
//   JWTs                          <jwt>
//   fixture ids                   <fixture:name>
//   other UUIDs                   <uuid:1>, <uuid:2>, ... in order of first appearance,
//                                 so equal ids stay equal and different ones stay different
//   timestamps within 3 days      <now|Z>, <now|+00:00> or <now|naive>, after their zone style
//   cookie expiry dates           <http-date>
// Timestamps the fixtures set (years away from now) stay as they are. Object keys are sorted,
// since their order means nothing to a JSON client; the order of arrays is kept.

const JWT = /eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+/g;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const DATETIME = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?/g;
const HTTP_DATE = /(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} \w{3} \d{4} \d{2}:\d{2}:\d{2} GMT/g;
const RECENT_MS = 3 * 24 * 60 * 60 * 1000;

export class Normalizer {
  private readonly uuids = new Map<string, string>();

  string(value: string): string {
    return value
      .replace(JWT, "<jwt>")
      .replace(UUID, (id) => this.uuid(id.toLowerCase()))
      .replace(DATETIME, (text, zone: string | undefined) => {
        const parsed = Date.parse(zone ? text.replace(" ", "T") : `${text.replace(" ", "T")}Z`);
        if (Number.isNaN(parsed) || Math.abs(parsed - Date.now()) > RECENT_MS) return text;
        return `<now|${zone === undefined ? "naive" : zone}>`;
      })
      .replace(HTTP_DATE, "<http-date>");
  }

  value(value: unknown): unknown {
    if (typeof value === "string") return this.string(value);
    if (Array.isArray(value)) return value.map((item) => this.value(item));
    if (value && typeof value === "object") {
      const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      return Object.fromEntries(entries.map(([key, item]) => [key, this.value(item)]));
    }
    return value;
  }

  private uuid(id: string): string {
    const fixture = FIXTURE_NAMES.get(id);
    if (fixture) return `<fixture:${fixture}>`;
    let placeholder = this.uuids.get(id);
    if (!placeholder) {
      placeholder = `<uuid:${this.uuids.size + 1}>`;
      this.uuids.set(id, placeholder);
    }
    return placeholder;
  }
}

/** Normalizes one value on its own. Use a shared Normalizer to keep ids consistent across values. */
export const normalize = (value: unknown) => new Normalizer().value(value);
