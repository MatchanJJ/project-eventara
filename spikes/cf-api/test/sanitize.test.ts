import { describe, expect, it } from "vitest";
import reference from "../contract/sanitize_cases.json";
import { candidates, PICK } from "../src/sanitize";
import { normalize, policyViolations } from "./sanitize-oracle";

type Case = (typeof reference.cases)[number];
type Mode = "sanitize_html" | "strip_html";

async function run(name: string, c: Case, mode: Mode) {
  const candidate = candidates[name]!;
  const out = await (mode === "sanitize_html" ? candidate.sanitizeHtml(c.input) : candidate.stripHtml(c.input));
  return { out, exact: out === c[mode], same: normalize(out) === normalize(c[mode]), violations: policyViolations(out) };
}

describe("the oracle", () => {
  it("finds nothing wrong with nh3's own output", () => {
    for (const c of reference.cases) expect(policyViolations(c.sanitize_html), c.input).toEqual([]);
  });
  it("catches unsafe output", () => {
    expect(policyViolations("<img src=x onerror=alert(1)>")).toContain("attribute img[onerror]");
    expect(policyViolations("<a href='java&#x09;script:alert(1)'>x</a>")).toContain("url a[href=java\tscript:alert(1)]");
    expect(policyViolations("<script>alert(1)</script>")).toContain("tag <script>");
  });
});

for (const name of Object.keys(candidates)) {
  describe(`candidate: ${name}`, () => {
    it("never produces markup outside the policy", async () => {
      const unsafe: string[] = [];
      for (const c of reference.cases) {
        for (const mode of ["sanitize_html", "strip_html"] as const) {
          const r = await run(name, c, mode);
          if (r.violations.length) unsafe.push(`${mode}(${JSON.stringify(c.input)}) -> ${JSON.stringify(r.out)}: ${r.violations.join(", ")}`);
        }
      }
      expect(unsafe).toEqual([]);
    });

    it("reports how close it is to nh3", async () => {
      const rows: Record<string, { cases: number; exact: number; equivalent: number }> = {};
      const misses: string[] = [];
      for (const c of reference.cases) {
        for (const mode of ["sanitize_html", "strip_html"] as const) {
          const r = await run(name, c, mode);
          const row = (rows[`${mode}/${c.kind}`] ??= { cases: 0, exact: 0, equivalent: 0 });
          row.cases++;
          row.exact += Number(r.exact);
          row.equivalent += Number(r.same);
          if (!r.same) misses.push(`${mode} ${c.kind}: ${JSON.stringify(c.input)}\n    nh3: ${JSON.stringify(c[mode])}\n    ${name}: ${JSON.stringify(r.out)}`);
        }
      }
      console.log(`\n== ${name}\n${JSON.stringify(rows)}\n${misses.join("\n")}`);
    });
  });
}

describe(`the pick (${PICK}) replaces nh3`, () => {
  it("gives nh3's markup for everything except attack payloads", async () => {
    const misses: string[] = [];
    for (const c of reference.cases.filter((c) => c.kind !== "attack")) {
      for (const mode of ["sanitize_html", "strip_html"] as const) {
        const r = await run(PICK, c, mode);
        if (!r.same) misses.push(`${mode}(${JSON.stringify(c.input)}) -> ${JSON.stringify(r.out)}, nh3 ${JSON.stringify(c[mode])}`);
      }
    }
    expect(misses).toEqual([]);
  });

  it("drops at least as much as nh3 on attack payloads", async () => {
    // Where the pick differs from nh3 on an attack, its text must be no longer than nh3's.
    // (+1: it keeps the harmless "x" of <math><mi>x</mi></math>, which nh3 drops.)
    for (const c of reference.cases.filter((c) => c.kind === "attack")) {
      for (const mode of ["sanitize_html", "strip_html"] as const) {
        const r = await run(PICK, c, mode);
        if (!r.same) expect(r.out.replace(/<[^>]*>/g, "").length, c.input).toBeLessThanOrEqual(c[mode].replace(/<[^>]*>/g, "").length + 1);
      }
    }
  });
});
