import { exports } from "cloudflare:workers";
import { expect, it } from "vitest";

it("GET /spike/db-timing reports query round trips", async () => {
  const res = await exports.default.fetch("http://spike.test/spike/db-timing?runs=3");
  expect(res.status).toBe(200);
  const body = (await res.json()) as { uncached_query_ms: { samples: number[] }; repeated_query_ms: { samples: number[] } };
  expect(body.uncached_query_ms.samples).toHaveLength(3);
  expect(body.repeated_query_ms.samples).toHaveLength(3);
});
