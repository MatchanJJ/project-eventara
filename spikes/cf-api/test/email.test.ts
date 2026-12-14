import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Locally, Miniflare stands in for Email Service: it accepts the message and
// returns a message id without sending anything. A real send needs the domain
// on Cloudflare (see RESULTS.md).
describe("POST /spike/email", () => {
  it("hands the message to the send_email binding", async () => {
    const res = await exports.default.fetch("http://spike.test/spike/email", { method: "POST" });
    const body = (await res.json()) as { success: boolean; messageId: string };
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body.success).toBe(true);
    expect(body.messageId).toBeTruthy();
  });
});
