import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

type Golden = { request: { params: Record<string, string | number> }; status: number; body: unknown };

// Responses recorded from the Python API by contract/capture_python.py, over the same seed data.
const goldens = import.meta.glob<Golden>("../contract/golden/*.json", { eager: true, import: "default" });

describe("GET /events/public matches the FastAPI response", () => {
  for (const [file, golden] of Object.entries(goldens)) {
    const name = file.split("/").pop()!.replace(".json", "");
    it(name, async () => {
      const params = new URLSearchParams(Object.entries(golden.request.params).map(([k, v]) => [k, String(v)]));
      const res = await exports.default.fetch(`http://spike.test/events/public?${params}`);
      expect(res.status).toBe(golden.status);
      expect(await res.json()).toStrictEqual(golden.body);
    });
  }

  it("found the golden files", () => {
    expect(Object.keys(goldens).length).toBeGreaterThanOrEqual(10);
  });
});
