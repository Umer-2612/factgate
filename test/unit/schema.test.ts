import { describe, expect, it } from "vitest";
import { parseJourney } from "../../src/journey/schema.js";
import { ftbFixedJourney } from "../fixtures/journeys.js";

describe("parseJourney", () => {
  it("accepts a well-formed journey", () => {
    const result = parseJourney(ftbFixedJourney());
    expect(result.ok).toBe(true);
  });

  it("rejects unknown fields so typos cannot hide a claim", () => {
    const journey = { ...ftbFixedJourney(), surprise: true };
    const result = parseJourney(journey);
    expect(result.ok).toBe(false);
  });

  it("reports the path of a bad nested block", () => {
    const journey = ftbFixedJourney([
      {
        type: "branch",
        id: "b",
        when: { field: "x", op: "eq", value: 1 },
        then: [{ type: "number", id: "n", label: "n", value: Number.NaN, unit: "percent" }],
      },
    ]);
    const result = parseJourney(journey);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0]?.path).toContain("then");
  });

  it("rejects a malformed fact key", () => {
    const journey = ftbFixedJourney([
      { type: "number", id: "n", label: "n", value: 1, unit: "percent", factRef: "NOT A KEY" },
    ]);
    expect(parseJourney(journey).ok).toBe(false);
  });

  it("requires an offset on publishAt", () => {
    expect(parseJourney({ ...ftbFixedJourney(), publishAt: "2026-06-01" }).ok).toBe(false);
  });
});
