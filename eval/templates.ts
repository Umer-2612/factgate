/**
 * Clean journey templates for the evaluation corpus. Each template is written
 * so that, rendered with its default values, every claim matches the seed
 * facts on its publish date. Defects are injected by changing those values.
 */
import type { Block, Journey } from "../src/journey/schema.js";

export const W = {
  repayments: "Warning: If you do not keep up your repayments you may lose your home.",
  totalCost:
    "Warning: You should consider the total cost of the mortgage and any applicable incentive included in a mortgage offer.",
  fixedEarly: "Warning: You may have to pay charges if you pay off a fixed-rate loan early.",
  variable2012: "Warning: The cost of your monthly repayments may increase.",
  variable2025:
    "Warning: Your interest rate may increase and the amount of your mortgage repayments may increase as a result.",
} as const;

/** A claim slot: one block whose number the defect injectors can change. */
export interface Slot {
  blockId: string;
  factKey: string;
  value: number;
  /** "cap" values can be pushed above the limit, "floor" values below it. */
  bound?: "cap" | "floor";
  /** Value that was true earlier (valid time) or believed earlier (recorded time) for this publish date. */
  stale?: number;
}

export interface TemplateSpec {
  values: Record<string, number>;
  /** Disclosure text overrides, by block id. */
  disclosures: Record<string, string>;
  removed: Set<string>;
  /** Disclosure ids moved into one arm of a branch. */
  branchOnly: Set<string>;
  extra: Block[];
}

export interface Template {
  name: string;
  publishDates: string[];
  slots(publishAt: string): Slot[];
  /** Required disclosures for this publish date: block id -> text. */
  disclosures(publishAt: string): Record<string, string>;
  /** Stale wording that a defect can swap in: block id -> old text. */
  staleWording(publishAt: string): Record<string, string>;
  render(spec: TemplateSpec, publishAt: string, variant: number, id: string): Journey;
}

const after = (a: string, b: string) => new Date(a).getTime() >= new Date(b).getTime();
const pick = <T>(items: readonly T[], i: number): T => items[i % items.length] as T;

function disclosureBlocks(spec: TemplateSpec, required: Record<string, string>): Block[] {
  const blocks: Block[] = [];
  const conditional: Block[] = [];
  for (const [id, text] of Object.entries(required)) {
    if (spec.removed.has(id)) continue;
    const block: Block = { type: "disclosure", id, text: spec.disclosures[id] ?? text };
    (spec.branchOnly.has(id) ? conditional : blocks).push(block);
  }
  if (conditional.length > 0) {
    blocks.push({
      type: "branch",
      id: "warnings-for-some",
      when: { field: "hasQuote", op: "eq", value: true },
      then: conditional,
    });
  }
  return blocks;
}

const LTI_PHRASES = [
  (v: number) => `You can usually borrow up to ${v}x your gross income.`,
  (v: number) => `Loans of up to ${v} times your income are available.`,
  (v: number) => `Most buyers can borrow a maximum of ${v} times their yearly income.`,
  (v: number) => `Borrow as much as ${v}x what you earn before tax.`,
  (v: number) => `The limit is ${v} times gross income for most applicants.`,
];
const DEPOSIT_PHRASES = [
  (v: number) => `You need a deposit of at least ${v}% of the price.`,
  (v: number) => `Save a minimum of ${v}% of the property value as a deposit.`,
  (v: number) => `Your deposit must be no less than ${v}% of the purchase price.`,
  (v: number) => `Plan for a deposit of at least ${v} per cent.`,
  (v: number) => `A deposit of ${v}% or more is needed.`,
];

const ftbFixed: Template = {
  name: "ftb-fixed",
  publishDates: ["2026-04-15T09:00:00Z", "2026-06-01T09:00:00Z", "2026-09-01T09:00:00Z"],
  slots: () => [
    { blockId: "lti", factKey: "cbi.mortgage.lti.ftb", value: 4, bound: "cap", stale: 3.5 },
    { blockId: "deposit", factKey: "cbi.mortgage.deposit.ftb", value: 10, bound: "floor" },
    { blockId: "aprc", factKey: "lender.mortgage.fixed3.aprc", value: 3.95 },
    { blockId: "term", factKey: "lender.mortgage.max-term", value: 35, bound: "cap" },
  ],
  disclosures: () => ({ "w-repay": W.repayments, "w-total": W.totalCost, "w-fixed": W.fixedEarly }),
  staleWording: () => ({}),
  render(spec, publishAt, variant, id) {
    const v = spec.values;
    return {
      id,
      version: 1,
      title: "How much could you borrow?",
      product: "mortgage",
      borrowerType: "ftb",
      rateType: "fixed",
      publishAt,
      screens: [
        {
          id: "intro",
          title: "Your first home",
          blocks: [
            {
              type: "text",
              id: "lti",
              text: pick(LTI_PHRASES, variant)(v.lti ?? 0),
              factRefs: ["cbi.mortgage.lti.ftb"],
            },
            {
              type: "text",
              id: "deposit",
              text: pick(DEPOSIT_PHRASES, variant)(v.deposit ?? 0),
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
              value: v.aprc ?? 0,
              unit: "percent",
              factRef: "lender.mortgage.fixed3.aprc",
            },
            {
              type: "branch",
              id: "age-check",
              when: { field: "age", op: "lt", value: 40 },
              then: [
                {
                  type: "number",
                  id: "term",
                  label: "Longest term you could choose",
                  value: v.term ?? 0,
                  unit: "years",
                  factRef: "lender.mortgage.max-term",
                  claim: "max",
                },
              ],
            },
            ...spec.extra,
            ...disclosureBlocks(spec, this.disclosures(publishAt)),
          ],
        },
      ],
    };
  },
};

const ssbVariable: Template = {
  name: "ssb-variable",
  publishDates: ["2026-05-01T09:00:00Z", "2026-08-01T09:00:00Z", "2026-10-01T09:00:00Z"],
  slots: () => [
    { blockId: "lti", factKey: "cbi.mortgage.lti.ssb", value: 3.5, bound: "cap" },
    {
      blockId: "deposit",
      factKey: "cbi.mortgage.deposit.ssb",
      value: 10,
      bound: "floor",
      stale: 20,
    },
    { blockId: "ltv", factKey: "cbi.mortgage.ltv.ssb", value: 90, bound: "cap", stale: 80 },
    { blockId: "svr", factKey: "lender.mortgage.variable.aprc", value: 4.45, stale: 4.4 },
    { blockId: "svr-rate", factKey: "lender.mortgage.variable.rate", value: 4.3 },
  ],
  disclosures: () => ({ "w-repay": W.repayments, "w-total": W.totalCost, "w-var": W.variable2025 }),
  staleWording: () => ({ "w-var": W.variable2012 }),
  render(spec, publishAt, variant, id) {
    const v = spec.values;
    return {
      id,
      version: 1,
      title: "Moving home",
      product: "mortgage",
      borrowerType: "ssb",
      rateType: "variable",
      publishAt,
      screens: [
        {
          id: "limits",
          title: "What movers can borrow",
          blocks: [
            {
              type: "text",
              id: "lti",
              text: pick(LTI_PHRASES, variant + 1)(v.lti ?? 0),
              factRefs: ["cbi.mortgage.lti.ssb"],
            },
            {
              type: "text",
              id: "deposit",
              text: pick(DEPOSIT_PHRASES, variant + 2)(v.deposit ?? 0),
              factRefs: ["cbi.mortgage.deposit.ssb"],
            },
            {
              type: "number",
              id: "ltv",
              label: "Highest loan-to-value",
              value: v.ltv ?? 0,
              unit: "percent",
              factRef: "cbi.mortgage.ltv.ssb",
              claim: "max",
            },
          ],
        },
        {
          id: "rate",
          title: "Our variable rate",
          blocks: [
            {
              type: "number",
              id: "svr",
              label: "Variable APRC",
              value: v.svr ?? 0,
              unit: "percent",
              factRef: "lender.mortgage.variable.aprc",
            },
            {
              type: "text",
              id: "svr-rate",
              text: `The interest rate is ${v["svr-rate"] ?? 0}% and can change.`,
              factRefs: ["lender.mortgage.variable.rate"],
            },
            ...spec.extra,
            ...disclosureBlocks(spec, this.disclosures(publishAt)),
          ],
        },
      ],
    };
  },
};

const btlFixed: Template = {
  name: "btl-fixed",
  publishDates: ["2026-04-01T09:00:00Z", "2026-07-01T09:00:00Z", "2026-10-01T09:00:00Z"],
  slots: () => [
    { blockId: "ltv", factKey: "cbi.mortgage.ltv.btl", value: 70, bound: "cap" },
    { blockId: "deposit", factKey: "cbi.mortgage.deposit.btl", value: 30, bound: "floor" },
    { blockId: "aprc", factKey: "lender.mortgage.fixed3.aprc", value: 3.95 },
    { blockId: "allowance", factKey: "cbi.mortgage.allowance.btl", value: 10 },
  ],
  disclosures: () => ({ "w-repay": W.repayments, "w-total": W.totalCost, "w-fixed": W.fixedEarly }),
  staleWording: () => ({}),
  render(spec, publishAt, variant, id) {
    const v = spec.values;
    const ltvPhrases = [
      (x: number) => `Buy-to-let loans go up to ${x}% of the property value.`,
      (x: number) => `You can borrow a maximum of ${x}% of what the property is worth.`,
      (x: number) => `We lend up to ${x}% loan-to-value on rental property.`,
    ];
    return {
      id,
      version: 1,
      title: "Buy-to-let calculator",
      product: "mortgage",
      borrowerType: "btl",
      rateType: "fixed",
      publishAt,
      screens: [
        {
          id: "btl",
          title: "Investment property",
          blocks: [
            {
              type: "text",
              id: "ltv",
              text: pick(ltvPhrases, variant)(v.ltv ?? 0),
              factRefs: ["cbi.mortgage.ltv.btl"],
            },
            {
              type: "text",
              id: "deposit",
              text: pick(DEPOSIT_PHRASES, variant + 3)(v.deposit ?? 0),
              factRefs: ["cbi.mortgage.deposit.btl"],
            },
            {
              type: "text",
              id: "allowance",
              text: `Lenders may go above the limits for ${v.allowance ?? 0}% of buy-to-let loans.`,
              factRefs: ["cbi.mortgage.allowance.btl"],
            },
          ],
        },
        {
          id: "price",
          title: "Price",
          blocks: [
            {
              type: "number",
              id: "aprc",
              label: "3-year fixed APRC",
              value: v.aprc ?? 0,
              unit: "percent",
              factRef: "lender.mortgage.fixed3.aprc",
            },
            ...spec.extra,
            ...disclosureBlocks(spec, this.disclosures(publishAt)),
          ],
        },
      ],
    };
  },
};

const savingsGoal: Template = {
  name: "savings-goal",
  publishDates: ["2026-03-01T09:00:00Z", "2026-08-01T09:00:00Z", "2026-10-15T09:00:00Z"],
  slots: (publishAt) => [
    after(publishAt, "2026-07-01T00:00:00Z")
      ? { blockId: "aer", factKey: "lender.savings.regular.aer", value: 2.25, stale: 2.5 }
      : { blockId: "aer", factKey: "lender.savings.regular.aer", value: 2.5 },
    { blockId: "max", factKey: "lender.savings.regular.max-monthly", value: 1000, bound: "cap" },
  ],
  disclosures: () => ({}),
  staleWording: () => ({}),
  render(spec, publishAt, variant, id) {
    const v = spec.values;
    const intro = [
      "Set a goal and see how long it takes.",
      "Plan your savings in three steps.",
      "Find out when you will reach your target.",
    ];
    return {
      id,
      version: 1,
      title: "Savings goal planner",
      product: "savings",
      publishAt,
      screens: [
        {
          id: "goal",
          title: "Your goal",
          blocks: [{ type: "text", id: "intro", text: pick(intro, variant) }],
        },
        {
          id: "plan",
          title: "Your plan",
          blocks: [
            {
              type: "number",
              id: "aer",
              label: "Regular saver AER",
              value: v.aer ?? 0,
              unit: "percent",
              factRef: "lender.savings.regular.aer",
            },
            {
              type: "number",
              id: "max",
              label: "Most you can save each month",
              value: v.max ?? 0,
              unit: "eur",
              factRef: "lender.savings.regular.max-monthly",
              claim: "max",
            },
            {
              type: "number",
              id: "projection",
              label: "Balance after 12 months",
              value: 6120,
              unit: "eur",
              computedFrom: ["lender.savings.regular.aer"],
            },
            {
              type: "branch",
              id: "big-saver",
              when: { field: "monthlyAmount", op: "gte", value: 500 },
              then: [
                {
                  type: "text",
                  id: "big-saver-text",
                  text: "You are close to the monthly maximum.",
                },
              ],
            },
            ...spec.extra,
          ],
        },
      ],
    };
  },
};

const ftbVariableEarly2026: Template = {
  name: "ftb-variable-early-2026",
  publishDates: ["2026-01-20T09:00:00Z", "2026-02-15T09:00:00Z", "2026-03-10T09:00:00Z"],
  slots: () => [
    { blockId: "lti", factKey: "cbi.mortgage.lti.ftb", value: 4, bound: "cap", stale: 3.5 },
    { blockId: "ltv", factKey: "cbi.mortgage.ltv.ftb", value: 90, bound: "cap" },
    { blockId: "svr", factKey: "lender.mortgage.variable.aprc", value: 4.45, stale: 4.4 },
  ],
  // Before 24 March 2026 the 2012 Code applies: no total-cost warning, old variable wording.
  disclosures: () => ({ "w-repay": W.repayments, "w-var": W.variable2012 }),
  staleWording: () => ({}),
  render(spec, publishAt, variant, id) {
    const v = spec.values;
    return {
      id,
      version: 1,
      title: "First home, variable rate",
      product: "mortgage",
      borrowerType: "ftb",
      rateType: "variable",
      publishAt,
      screens: [
        {
          id: "limits",
          title: "Borrowing limits",
          blocks: [
            {
              type: "text",
              id: "lti",
              text: pick(LTI_PHRASES, variant + 2)(v.lti ?? 0),
              factRefs: ["cbi.mortgage.lti.ftb"],
            },
            {
              type: "text",
              id: "ltv",
              text: `You can borrow up to ${v.ltv ?? 0}% of the price of your first home.`,
              factRefs: ["cbi.mortgage.ltv.ftb"],
            },
          ],
        },
        {
          id: "rate",
          title: "Rate",
          blocks: [
            {
              type: "number",
              id: "svr",
              label: "Variable APRC",
              value: v.svr ?? 0,
              unit: "percent",
              factRef: "lender.mortgage.variable.aprc",
            },
            ...spec.extra,
            ...disclosureBlocks(spec, this.disclosures(publishAt)),
          ],
        },
      ],
    };
  },
};

const ssbFixed2027: Template = {
  name: "ssb-fixed-2027",
  publishDates: ["2027-01-15T09:00:00Z", "2027-02-01T09:00:00Z", "2027-03-01T09:00:00Z"],
  slots: () => [
    { blockId: "lti", factKey: "cbi.mortgage.lti.ssb", value: 3.5, bound: "cap" },
    { blockId: "aprc", factKey: "lender.mortgage.fixed3.aprc", value: 3.85, stale: 3.95 },
    { blockId: "rate", factKey: "lender.mortgage.fixed3.rate", value: 3.8 },
    { blockId: "allowance", factKey: "cbi.mortgage.allowance.ssb", value: 15 },
  ],
  disclosures: () => ({ "w-repay": W.repayments, "w-total": W.totalCost, "w-fixed": W.fixedEarly }),
  staleWording: () => ({}),
  render(spec, publishAt, variant, id) {
    const v = spec.values;
    return {
      id,
      version: 1,
      title: "Switch and move",
      product: "mortgage",
      borrowerType: "ssb",
      rateType: "fixed",
      publishAt,
      screens: [
        {
          id: "limits",
          title: "Limits for movers",
          blocks: [
            {
              type: "text",
              id: "lti",
              text: pick(LTI_PHRASES, variant + 3)(v.lti ?? 0),
              factRefs: ["cbi.mortgage.lti.ssb"],
            },
            {
              type: "text",
              id: "allowance",
              text: `Up to ${v.allowance ?? 0}% of mover loans can go above the limits.`,
              factRefs: ["cbi.mortgage.allowance.ssb"],
            },
          ],
        },
        {
          id: "price",
          title: "Price",
          blocks: [
            {
              type: "number",
              id: "aprc",
              label: "3-year fixed APRC",
              value: v.aprc ?? 0,
              unit: "percent",
              factRef: "lender.mortgage.fixed3.aprc",
            },
            {
              type: "number",
              id: "rate",
              label: "3-year fixed interest rate",
              value: v.rate ?? 0,
              unit: "percent",
              factRef: "lender.mortgage.fixed3.rate",
            },
            ...spec.extra,
            ...disclosureBlocks(spec, this.disclosures(publishAt)),
          ],
        },
      ],
    };
  },
};

export const TEMPLATES: Template[] = [
  ftbFixed,
  ssbVariable,
  btlFixed,
  savingsGoal,
  ftbVariableEarly2026,
  ssbFixed2027,
];

export function baseSpec(template: Template, publishAt: string): TemplateSpec {
  return {
    values: Object.fromEntries(template.slots(publishAt).map((s) => [s.blockId, s.value])),
    disclosures: {},
    removed: new Set(),
    branchOnly: new Set(),
    extra: [],
  };
}
