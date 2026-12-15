import type { Context } from "hono";
import { validateEmail } from "./email-address";
import { RequestValidationError, type ValidationErrorItem } from "./http";

// Request validation with the errors FastAPI and pydantic 2 give, since the frontends show them
// and the contract suite pins them: one item per field, in the model's field order, with
// pydantic's loc, msg and type. Only the checks the ported schemas use are here.

type Issue = { msg: string; type: string };

/** A field's parser: the value to use, or the issue pydantic would report. */
export type FieldSpec<T> = {
  /** Whether a missing key is allowed; it then gets `fallback`. */
  optional: boolean;
  fallback?: T;
  parse(value: unknown): { ok: true; value: T } | { ok: false; issue: Issue };
};

type Shape = Record<string, FieldSpec<unknown>>;
export type Parsed<S extends Shape> = { [K in keyof S]: S[K] extends FieldSpec<infer T> ? T : never };

const ok = <T>(value: T) => ({ ok: true as const, value });
const fail = (msg: string, type: string) => ({ ok: false as const, issue: { msg, type } });
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Python's len(): code points, not UTF-16 units. */
const length = (value: string) => [...value].length;

type StrOptions = { min?: number; max?: number; pattern?: RegExp; patternSource?: string; validate?: (value: string) => string };

/** pydantic `str` with Field(min_length, max_length, pattern) and an "after" field_validator. */
export function str(options: StrOptions = {}): FieldSpec<string> {
  return {
    optional: false,
    parse(value) {
      if (typeof value !== "string") return fail("Input should be a valid string", "string_type");
      if (options.min !== undefined && length(value) < options.min) return fail(`String should have at least ${plural(options.min, "character")}`, "string_too_short");
      if (options.max !== undefined && length(value) > options.max) return fail(`String should have at most ${plural(options.max, "character")}`, "string_too_long");
      if (options.pattern && !options.pattern.test(value)) return fail(`String should match pattern '${options.patternSource ?? options.pattern.source}'`, "string_pattern_mismatch");
      if (options.validate) {
        try {
          return ok(options.validate(value));
        } catch (err) {
          return fail(`Value error, ${(err as Error).message}`, "value_error");
        }
      }
      return ok(value);
    },
  };
}

/** `T | None = default`: a missing key or null gives `fallback`. */
export function nullable<T>(spec: FieldSpec<T>, fallback: T | null = null): FieldSpec<T | null> {
  return {
    optional: true,
    fallback,
    parse: (value) => (value === null ? ok(null) : spec.parse(value)),
  };
}

const TRUE_STRINGS = ["1", "on", "t", "true", "y", "yes"];
const FALSE_STRINGS = ["0", "off", "f", "false", "n", "no"];

/** pydantic `bool` in lax mode. */
export function bool(): FieldSpec<boolean> {
  return {
    optional: false,
    parse(value) {
      if (typeof value === "boolean") return ok(value);
      if (typeof value === "number") {
        if (value === 1) return ok(true);
        if (value === 0) return ok(false);
        return fail("Input should be a valid boolean, unable to interpret input", "bool_parsing");
      }
      if (typeof value === "string") {
        const text = value.trim().toLowerCase();
        if (TRUE_STRINGS.includes(text)) return ok(true);
        if (FALSE_STRINGS.includes(text)) return ok(false);
        return fail("Input should be a valid boolean, unable to interpret input", "bool_parsing");
      }
      return fail("Input should be a valid boolean", "bool_type");
    },
  };
}

/** A StrEnum field: the value must be one of the members' values. */
export function oneOf<const V extends readonly string[]>(values: V): FieldSpec<V[number]> {
  const quoted = values.map((v) => `'${v}'`);
  const expected = quoted.length > 1 ? `${quoted.slice(0, -1).join(", ")} or ${quoted.at(-1)}` : quoted[0];
  return {
    optional: false,
    parse: (value) => (typeof value === "string" && values.includes(value) ? ok(value as V[number]) : fail(`Input should be ${expected}`, "enum")),
  };
}

/** pydantic `EmailStr`: the address email-validator normalizes it to. */
export function email(): FieldSpec<string> {
  return {
    optional: false,
    parse(value) {
      if (typeof value !== "string") return fail("Input should be a valid string", "string_type");
      const result = validateEmail(value);
      return result.ok ? ok(result.email) : fail(`value is not a valid email address: ${result.reason}`, "value_error");
    },
  };
}

function validate<S extends Shape>(shape: S, input: Record<string, unknown>, prefix: (string | number)[]): { data: Parsed<S>; errors: ValidationErrorItem[] } {
  const data: Record<string, unknown> = {};
  const errors: ValidationErrorItem[] = [];
  for (const [name, spec] of Object.entries(shape)) {
    if (!Object.hasOwn(input, name)) {
      if (spec.optional) data[name] = spec.fallback ?? null;
      else errors.push({ loc: [...prefix, name], msg: "Field required", type: "missing" });
      continue;
    }
    const result = spec.parse(input[name]);
    if (result.ok) data[name] = result.value;
    else errors.push({ loc: [...prefix, name], ...result.issue });
  }
  return { data: data as Parsed<S>, errors };
}

/**
 * The JSON body, read the way FastAPI does for a single body model: no body is "Field
 * required" at ["body"]; a JSON content type (or none) is parsed as JSON; any other content
 * type leaves raw bytes, which no model accepts.
 */
async function readBody(c: Context): Promise<{ value: unknown } | { error: ValidationErrorItem }> {
  const text = await c.req.text();
  if (text === "") return { error: { loc: ["body"], msg: "Field required", type: "missing" } };
  const contentType = c.req.header("content-type");
  const mediaType = contentType?.split(";")[0]?.trim().toLowerCase();
  const isJson = !contentType || mediaType === "application/json" || (mediaType?.startsWith("application/") && mediaType.endsWith("+json"));
  if (!isJson) return { value: text };
  try {
    return { value: JSON.parse(text) };
  } catch (err) {
    const position = Number(/position (\d+)/.exec((err as Error).message)?.[1] ?? 0);
    return { error: { loc: ["body", position], msg: "JSON decode error", type: "json_invalid" } };
  }
}

/** Parses the JSON body against `shape`, or throws the 422 FastAPI would answer. */
export async function body<S extends Shape>(c: Context, shape: S): Promise<Parsed<S>> {
  const read = await readBody(c);
  if ("error" in read) throw new RequestValidationError([read.error]);
  const value = read.value;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new RequestValidationError([{ loc: ["body"], msg: "Input should be a valid dictionary or object to extract fields from", type: "model_attributes_type" }]);
  }
  const { data, errors } = validate(shape, value as Record<string, unknown>, ["body"]);
  if (errors.length) throw new RequestValidationError(errors);
  return data;
}

/** An `int = Query(default, ge, le)` parameter. FastAPI reads the last value when one is repeated. */
export function intQuery(c: Context, name: string, options: { fallback: number; ge?: number; le?: number }): number {
  const raw = c.req.queries(name)?.at(-1);
  if (raw === undefined) return options.fallback;
  const fail = (msg: string, type: string): never => {
    throw new RequestValidationError([{ loc: ["query", name], msg, type }]);
  };
  const text = raw.trim();
  if (!/^[+-]?\d+$/.test(text)) fail("Input should be a valid integer, unable to parse string as an integer", "int_parsing");
  const value = Number(text);
  if (options.ge !== undefined && value < options.ge) fail(`Input should be greater than or equal to ${options.ge}`, "greater_than_equal");
  if (options.le !== undefined && value > options.le) fail(`Input should be less than or equal to ${options.le}`, "less_than_equal");
  return value;
}
