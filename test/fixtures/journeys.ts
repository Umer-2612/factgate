import type { Block, Journey } from "../../src/journey/schema.js";

export const WARNING_REPAYMENTS =
  "Warning: If you do not keep up your repayments you may lose your home.";
export const WARNING_TOTAL_COST =
  "Warning: You should consider the total cost of the mortgage and any applicable incentive included in a mortgage offer.";
export const WARNING_FIXED_EARLY =
  "Warning: You may have to pay charges if you pay off a fixed-rate loan early.";
export const WARNING_VARIABLE_2012 = "Warning: The cost of your monthly repayments may increase.";
export const WARNING_VARIABLE_2025 =
  "Warning: Your interest rate may increase and the amount of your mortgage repayments may increase as a result.";

export function ftbFixedJourney(extraBlocks: Block[] = []): Journey {
  return {
    id: "ftb-fixed-affordability",
    version: 1,
    title: "How much could you borrow?",
    product: "mortgage",
    borrowerType: "ftb",
    rateType: "fixed",
    publishAt: "2026-06-01T09:00:00Z",
    screens: [
      {
        id: "intro",
        title: "Your first home",
        blocks: [
          {
            type: "text",
            id: "lti-intro",
            text: "As a first-time buyer you can usually borrow up to 4x your gross income.",
            factRefs: ["cbi.mortgage.lti.ftb"],
          },
          {
            type: "text",
            id: "deposit-intro",
            text: "You need a deposit of at least 10% of the price.",
            factRefs: ["cbi.mortgage.deposit.ftb"],
          },
        ],
      },
      {
        id: "result",
        title: "Your result",
        blocks: [
          {
            type: "number",
            id: "estimate",
            label: "Estimated maximum loan",
            value: 320000,
            unit: "eur",
            computedFrom: ["cbi.mortgage.lti.ftb"],
          },
          {
            type: "number",
            id: "aprc",
            label: "3-year fixed APRC",
            value: 3.95,
            unit: "percent",
            factRef: "lender.mortgage.fixed3.aprc",
          },
          {
            type: "branch",
            id: "long-term",
            when: { field: "age", op: "lt", value: 40 },
            then: [
              {
                type: "number",
                id: "term",
                label: "Longest term",
                value: 35,
                unit: "years",
                factRef: "lender.mortgage.max-term",
                claim: "max",
              },
            ],
          },
          ...extraBlocks,
          { type: "disclosure", id: "w-repay", text: WARNING_REPAYMENTS },
          { type: "disclosure", id: "w-total", text: WARNING_TOTAL_COST },
          { type: "disclosure", id: "w-fixed", text: WARNING_FIXED_EARLY },
        ],
      },
    ],
  };
}

/** The same journey published in 2027, when the example fixed APRC is 3.85%. */
export function ftbFixedJourney2027(extraBlocks: Block[] = []): Journey {
  const base = ftbFixedJourney(extraBlocks);
  return {
    ...base,
    publishAt: "2027-01-10T09:00:00Z",
    screens: base.screens.map((s) => ({
      ...s,
      blocks: s.blocks.map((b) =>
        b.id === "aprc" && b.type === "number" ? { ...b, value: 3.85 } : b,
      ),
    })),
  };
}
