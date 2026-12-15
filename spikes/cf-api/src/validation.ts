/**
 * Just enough of FastAPI's query validation for the spike route, with
 * Pydantic's messages, so a 422 has the same body as the Python API in
 * production (DEBUG=False): {success, message, errors: [{loc, msg, type}]}.
 */
export type ValidationErrorItem = { loc: (string | number)[]; msg: string; type: string };

export class QueryValidationError extends Error {
  constructor(readonly errors: ValidationErrorItem[]) {
    super("Validation failed.");
  }
}

type IntRule = { default: number; ge?: number; le?: number };

export function readIntQuery(query: URLSearchParams, name: string, rule: IntRule, errors: ValidationErrorItem[]): number {
  const raw = query.get(name);
  if (raw === null) return rule.default;
  const loc = ["query", name];
  // Pydantic (lax mode) strips whitespace and accepts an optional sign; anything else is int_parsing.
  if (!/^\s*[+-]?\d+\s*$/.test(raw)) {
    errors.push({ loc, msg: "Input should be a valid integer, unable to parse string as an integer", type: "int_parsing" });
    return rule.default;
  }
  const value = Number.parseInt(raw, 10);
  if (rule.ge !== undefined && value < rule.ge) {
    errors.push({ loc, msg: `Input should be greater than or equal to ${rule.ge}`, type: "greater_than_equal" });
  } else if (rule.le !== undefined && value > rule.le) {
    errors.push({ loc, msg: `Input should be less than or equal to ${rule.le}`, type: "less_than_equal" });
  }
  return value;
}
