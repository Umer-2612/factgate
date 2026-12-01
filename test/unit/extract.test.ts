import { describe, expect, it } from "vitest";
import {
  describeLocation,
  extract,
  normaliseText,
  numbersInText,
} from "../../src/journey/extract.js";
import { WARNING_REPAYMENTS, ftbFixedJourney } from "../fixtures/journeys.js";

describe("numbersInText", () => {
  it("finds percentages and income multiples with their qualifiers", () => {
    const found = numbersInText(
      "Borrow up to 4x income, 3.5 times for movers, at least 10% deposit, rate 3.95 %.",
    );
    expect(found).toEqual([
      { value: 4, unit: "multiple", raw: "4x", kind: "max" },
      { value: 3.5, unit: "multiple", raw: "3.5 times", kind: "equals" },
      { value: 10, unit: "percent", raw: "10%", kind: "min" },
      { value: 3.95, unit: "percent", raw: "3.95 %", kind: "equals" },
    ]);
  });

  it("reads 'per cent' as a percentage", () => {
    expect(numbersInText("a 90 per cent mortgage")[0]).toMatchObject({
      value: 90,
      unit: "percent",
    });
  });

  it("ignores euro amounts, years and words like 'exactly'", () => {
    expect(
      numbersInText("A couple earning €100,000 in 2026 can expect a reply in 5 days."),
    ).toEqual([]);
  });

  it("does not read numbers written as words (a known gap)", () => {
    expect(numbersInText("borrow up to four times your income")).toEqual([]);
  });
});

describe("extract", () => {
  it("collects claims, computed figures and texts with locations", () => {
    const result = extract(ftbFixedJourney());
    expect(result.claims.map((c) => [c.location.blockId, c.value, c.kind])).toEqual([
      ["lti-intro", 4, "max"],
      ["deposit-intro", 10, "min"],
      ["aprc", 3.95, "equals"],
      ["term", 35, "max"],
    ]);
    expect(result.computed).toHaveLength(1);
    const term = result.claims.find((c) => c.location.blockId === "term");
    expect(term?.location.path).toBe("screens[1].blocks[2].then[0]");
    expect(term?.location.conditions).toEqual([{ field: "age", op: "lt", value: 40 }]);
  });

  it("treats a text as always shown only when every branch arm shows it", () => {
    const both = ftbFixedJourney([
      {
        type: "branch",
        id: "b",
        when: { field: "x", op: "eq", value: "y" },
        then: [
          { type: "disclosure", id: "d1", text: "Shared" },
          { type: "disclosure", id: "d3", text: "Only then" },
        ],
        otherwise: [{ type: "disclosure", id: "d2", text: "shared." }],
      },
    ]);
    const shown = extract(both).alwaysShownTexts;
    expect(shown.has("shared")).toBe(true);
    expect(shown.has("only then")).toBe(false);
    expect(shown.has(normaliseText(WARNING_REPAYMENTS))).toBe(true);
  });

  it("negates the condition on the otherwise arm", () => {
    const journey = ftbFixedJourney([
      {
        type: "branch",
        id: "b",
        when: { field: "income", op: "gt", value: 50000 },
        then: [],
        otherwise: [{ type: "number", id: "n", label: "n", value: 1, unit: "percent" }],
      },
    ]);
    const claim = extract(journey).claims.find((c) => c.location.blockId === "n");
    expect(claim?.location.conditions).toEqual([{ field: "income", op: "lte", value: 50000 }]);
    if (claim === undefined) throw new Error("claim not found");
    expect(describeLocation(claim.location)).toBe(
      'screen "Your result", block "n" (shown only when income is at most 50000)',
    );
  });
});

describe("normaliseText", () => {
  it("ignores case, curly quotes, spacing and the final full stop", () => {
    expect(normaliseText("  Warning:  It’s   FINE. ")).toBe("warning: it's fine");
  });
});
