import { describe, expect, it } from "vitest";
import { DEMO_IE_TENANT_ID, seedToVersions, visibleTo } from "../../src/facts/demo-facts.js";
import { InMemoryFactSource } from "../../src/facts/types.js";
import type { Block, Journey } from "../../src/journey/schema.js";
import { gateJourney, referencedKeys } from "../../src/rules/engine.js";
import type { GateReport } from "../../src/rules/types.js";
import {
  WARNING_FIXED_EARLY,
  WARNING_TOTAL_COST,
  WARNING_VARIABLE_2012,
  WARNING_VARIABLE_2025,
  ftbFixedJourney,
} from "../fixtures/journeys.js";

const facts = new InMemoryFactSource(seedToVersions(visibleTo(DEMO_IE_TENANT_ID)));
const NOW = new Date("2026-12-01T00:00:00Z");

async function gate(journey: Journey, knownAt = NOW): Promise<GateReport> {
  return (await gateJourney(journey, facts, knownAt)).report;
}

function ruleIds(report: GateReport): string[] {
  return report.findings.map((f) => f.ruleId);
}

function withoutBlock(journey: Journey, blockId: string): Journey {
  return {
    ...journey,
    screens: journey.screens.map((s) => ({
      ...s,
      blocks: s.blocks.filter((b) => b.id !== blockId),
    })),
  };
}

function variableJourney(publishAt: string, warning: string): Journey {
  const base = withoutBlock(withoutBlock(ftbFixedJourney(), "w-fixed"), "aprc");
  const extra: Block[] = [
    {
      type: "number",
      id: "svr",
      label: "Variable APRC",
      value: 4.45,
      unit: "percent",
      factRef: "lender.mortgage.variable.aprc",
    },
    { type: "disclosure", id: "w-var", text: warning },
  ];
  return {
    ...base,
    rateType: "variable",
    publishAt,
    screens: base.screens.map((s, i) => (i === 1 ? { ...s, blocks: [...s.blocks, ...extra] } : s)),
  };
}

describe("gate rules", () => {
  it("passes a clean journey and records the fact versions it used", async () => {
    const report = await gate(ftbFixedJourney());
    expect(report.findings).toEqual([]);
    expect(report.decision).toBe("pass");
    expect(report.factVersionIds.length).toBeGreaterThanOrEqual(6);
  });

  it("FG001: flags a rate that does not match the fact", async () => {
    const journey = ftbFixedJourney([
      {
        type: "number",
        id: "bad-rate",
        label: "Rate",
        value: 3.8,
        unit: "percent",
        factRef: "lender.mortgage.fixed3.aprc",
      },
    ]);
    const report = await gate(journey);
    expect(ruleIds(report)).toEqual(["FG001"]);
    expect(report.findings[0]?.message).toContain("3.95%");
    expect(report.decision).toBe("block");
  });

  it("FG002: flags a limit that matches the pre-2023 value", async () => {
    const journey = ftbFixedJourney([
      {
        type: "text",
        id: "old-lti",
        text: "First-time buyers can borrow 3.5 times their income.",
        factRefs: ["cbi.mortgage.lti.ftb"],
      },
    ]);
    const report = await gate(journey);
    expect(ruleIds(report)).toEqual(["FG002"]);
    expect(report.findings[0]?.message).toContain("until 1 January 2023");
  });

  it("FG002: flags a value that was recorded wrongly and corrected later", async () => {
    const journey = variableJourney("2026-06-01T09:00:00Z", WARNING_VARIABLE_2025);
    const stale = {
      ...journey,
      screens: journey.screens.map((s) => ({
        ...s,
        blocks: s.blocks.map((b) =>
          b.id === "svr" && b.type === "number" ? { ...b, value: 4.4 } : b,
        ),
      })),
    };
    const report = await gate(stale);
    expect(ruleIds(report)).toEqual(["FG002"]);
    expect(report.findings[0]?.message).toContain("corrected on 10 February 2026");
  });

  it("uses what was known at knownAt: before the correction 4.4 was the answer", async () => {
    const journey = variableJourney("2026-01-15T09:00:00Z", WARNING_VARIABLE_2012);
    const asBelieved = {
      ...journey,
      screens: journey.screens.map((s) => ({
        ...s,
        blocks: s.blocks
          .filter((b) => b.id !== "w-total")
          .map((b) => (b.id === "svr" && b.type === "number" ? { ...b, value: 4.4 } : b)),
      })),
    };
    const report = await gate(asBelieved, new Date("2026-02-01T00:00:00Z"));
    expect(report.findings).toEqual([]);
  });

  it("FG003: flags a missing warning", async () => {
    const report = await gate(withoutBlock(ftbFixedJourney(), "w-fixed"));
    expect(ruleIds(report)).toEqual(["FG003"]);
    expect(report.findings[0]?.location).toBeNull();
    expect(report.findings[0]?.expected).toBe(WARNING_FIXED_EARLY);
  });

  it("FG003: flags a warning shown on only one branch", async () => {
    const base = withoutBlock(ftbFixedJourney(), "w-total");
    const journey = {
      ...base,
      screens: base.screens.map((s, i) =>
        i === 1
          ? {
              ...s,
              blocks: [
                ...s.blocks,
                {
                  type: "branch" as const,
                  id: "only-some",
                  when: { field: "income", op: "gt" as const, value: 80000 },
                  then: [
                    { type: "disclosure" as const, id: "w-total-b", text: WARNING_TOTAL_COST },
                  ],
                },
              ],
            }
          : s,
      ),
    };
    const report = await gate(journey);
    expect(ruleIds(report)).toEqual(["FG003"]);
    expect(report.findings[0]?.message).toContain("some customers never see it");
  });

  it("FG002: flags the 2012 variable-rate wording after the 2025 Code came into force", async () => {
    const report = await gate(variableJourney("2026-06-01T09:00:00Z", WARNING_VARIABLE_2012));
    expect(ruleIds(report)).toEqual(["FG002"]);
    expect(report.findings[0]?.expected).toBe(WARNING_VARIABLE_2025);
  });

  it("accepts the 2012 wording for a journey published before 24 March 2026", async () => {
    const journey = withoutBlock(
      variableJourney("2026-02-01T09:00:00Z", WARNING_VARIABLE_2012),
      "w-total",
    );
    const report = await gate(journey);
    expect(report.findings).toEqual([]);
  });

  it("FG004: flags a promise above the loan-to-income cap", async () => {
    const journey = ftbFixedJourney([
      {
        type: "text",
        id: "lti-high",
        text: "Borrow up to 4.5x your income.",
        factRefs: ["cbi.mortgage.lti.ftb"],
      },
    ]);
    const report = await gate(journey);
    expect(ruleIds(report)).toEqual(["FG004"]);
  });

  it("FG004: flags a deposit below the floor", async () => {
    const journey = ftbFixedJourney([
      {
        type: "number",
        id: "dep",
        label: "Minimum deposit",
        value: 5,
        unit: "percent",
        factRef: "cbi.mortgage.deposit.ftb",
        claim: "min",
      },
    ]);
    expect(ruleIds(await gate(journey))).toEqual(["FG004"]);
  });

  it("FG005: flags a number on a branch with no fact behind it", async () => {
    const journey = ftbFixedJourney([
      {
        type: "branch",
        id: "promo",
        when: { field: "income", op: "gt", value: 90000 },
        then: [{ type: "text", id: "promo-text", text: "You qualify for a 3.5% rate." }],
      },
    ]);
    const report = await gate(journey);
    expect(ruleIds(report)).toEqual(["FG005"]);
    expect(report.findings[0]?.message).toMatch(/^Some customers/);
  });

  it("FG005: flags a cited fact that does not exist", async () => {
    const journey = ftbFixedJourney([
      {
        type: "number",
        id: "ghost",
        label: "Ghost",
        value: 1,
        unit: "percent",
        factRef: "lender.mortgage.ghost",
      },
    ]);
    expect(ruleIds(await gate(journey))).toEqual(["FG005"]);
  });

  it("FG005: flags a computed figure whose input fact does not exist", async () => {
    const journey = ftbFixedJourney([
      {
        type: "number",
        id: "calc",
        label: "Calc",
        value: 1,
        unit: "eur",
        computedFrom: ["lender.mortgage.ghost"],
      },
    ]);
    expect(ruleIds(await gate(journey))).toEqual(["FG005"]);
  });

  it("FG005: flags text citing only facts of another unit", async () => {
    const journey = ftbFixedJourney([
      { type: "text", id: "unit", text: "Borrow 4% more.", factRefs: ["cbi.mortgage.lti.ftb"] },
    ]);
    expect(ruleIds(await gate(journey))).toEqual(["FG005"]);
  });

  it("FG006: warns, without blocking, when a fact changes soon after publish", async () => {
    const journey = { ...ftbFixedJourney(), publishAt: "2026-12-01T09:00:00Z" };
    const report = await gate(journey);
    expect(ruleIds(report)).toEqual(["FG006"]);
    expect(report.decision).toBe("pass");
  });

  it("lists every referenced key once", () => {
    expect(referencedKeys(ftbFixedJourney())).toEqual([
      "cbi.mortgage.deposit.ftb",
      "cbi.mortgage.lti.ftb",
      "lender.mortgage.fixed3.aprc",
      "lender.mortgage.max-term",
    ]);
  });
});
