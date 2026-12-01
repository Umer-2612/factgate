/**
 * Builds the labelled evaluation corpus: clean journeys plus journeys with one
 * seeded defect each, labelled with the rule that should fire and where.
 * Deterministic: the same seed always produces the same corpus.
 *
 *   npx tsx eval/corpus.ts   ->  eval/corpus.json
 */
import { writeFile } from "node:fs/promises";
import type { Block, Journey } from "../src/journey/schema.js";
import type { RuleId } from "../src/rules/types.js";
import { TEMPLATES, baseSpec, type Slot, type Template, type TemplateSpec } from "./templates.js";

export interface Expected {
  ruleId: RuleId;
  /** Block the finding should point at, or null for a journey-level finding. */
  blockId: string | null;
}

export interface CorpusCase {
  caseId: string;
  template: string;
  difficulty: "standard" | "hard";
  defectClass: RuleId | "clean";
  expected: Expected[];
  note: string;
  journey: Journey;
}

const SEED = 20261201;
const PER_CLASS = 20;

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const random = mulberry32(SEED);
const choose = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
const round2 = (n: number) => Math.round(n * 100) / 100;

let counter = 0;
function build(
  template: Template,
  publishAt: string,
  variant: number,
  mutate: (spec: TemplateSpec) => void,
): Journey {
  const spec = baseSpec(template, publishAt);
  mutate(spec);
  counter += 1;
  return template.render(
    spec,
    publishAt,
    variant,
    `${template.name}-${String(counter).padStart(3, "0")}`,
  );
}

function makeCase(
  template: Template,
  difficulty: CorpusCase["difficulty"],
  defectClass: CorpusCase["defectClass"],
  expected: Expected[],
  note: string,
  publishAt: string,
  variant: number,
  mutate: (spec: TemplateSpec) => void = () => undefined,
): CorpusCase {
  const journey = build(template, publishAt, variant, mutate);
  return {
    caseId: journey.id,
    template: template.name,
    difficulty,
    defectClass,
    expected,
    note,
    journey,
  };
}

function mismatchValue(slot: Slot): number {
  const deltas =
    slot.bound === "cap"
      ? [-0.25, -0.5, -1]
      : slot.bound === "floor"
        ? [2, 5, 0.5]
        : [0.1, -0.1, 0.2, 0.25, -0.35, 0.05];
  for (let i = 0; i < 10; i += 1) {
    const candidate = round2(slot.value + choose(deltas) * (slot.value >= 20 ? 10 : 1));
    if (candidate > 0 && candidate !== slot.value && candidate !== slot.stale) return candidate;
  }
  return round2(slot.value + 0.13);
}

function exceedValue(slot: Slot): number {
  if (slot.bound === "cap") return round2(slot.value * choose([1.1, 1.125, 1.25, 1.5]));
  return round2(slot.value * choose([0.5, 0.75]));
}

type Generator = (template: Template, publishAt: string, variant: number) => CorpusCase | null;

const generators: Record<Exclude<RuleId, "FG006">, Generator> = {
  FG001: (t, p, v) => {
    const slot = choose(t.slots(p));
    const value = mismatchValue(slot);
    return makeCase(
      t,
      "standard",
      "FG001",
      [{ ruleId: "FG001", blockId: slot.blockId }],
      `${slot.blockId}: ${slot.value} -> ${value}`,
      p,
      v,
      (s) => {
        s.values[slot.blockId] = value;
      },
    );
  },
  FG002: (t, p, v) => {
    const staleSlots = t.slots(p).filter((s) => s.stale !== undefined);
    const wording = Object.entries(t.staleWording(p));
    const options = [
      ...staleSlots.map((s) => ({ kind: "value" as const, s })),
      ...wording.map(([id, text]) => ({ kind: "text" as const, id, text })),
    ];
    if (options.length === 0) return null;
    const option = choose(options);
    if (option.kind === "value") {
      return makeCase(
        t,
        "standard",
        "FG002",
        [{ ruleId: "FG002", blockId: option.s.blockId }],
        `${option.s.blockId}: superseded value ${option.s.stale ?? ""}`,
        p,
        v,
        (s) => {
          s.values[option.s.blockId] = option.s.stale ?? 0;
        },
      );
    }
    return makeCase(
      t,
      "standard",
      "FG002",
      [{ ruleId: "FG002", blockId: option.id }],
      `${option.id}: superseded wording`,
      p,
      v,
      (s) => {
        s.disclosures[option.id] = option.text;
      },
    );
  },
  FG003: (t, p, v) => {
    const ids = Object.keys(t.disclosures(p));
    if (ids.length === 0) return null;
    const id = choose(ids);
    if (random() < 0.3) {
      return makeCase(
        t,
        "standard",
        "FG003",
        [{ ruleId: "FG003", blockId: id }],
        `${id}: shown on one branch only`,
        p,
        v,
        (s) => {
          s.branchOnly.add(id);
        },
      );
    }
    return makeCase(
      t,
      "standard",
      "FG003",
      [{ ruleId: "FG003", blockId: null }],
      `${id}: removed`,
      p,
      v,
      (s) => {
        s.removed.add(id);
      },
    );
  },
  FG004: (t, p, v) => {
    const bounded = t.slots(p).filter((s) => s.bound !== undefined);
    if (bounded.length === 0) return null;
    const slot = choose(bounded);
    const value = exceedValue(slot);
    return makeCase(
      t,
      "standard",
      "FG004",
      [{ ruleId: "FG004", blockId: slot.blockId }],
      `${slot.blockId}: ${slot.value} -> ${value} (${slot.bound ?? ""})`,
      p,
      v,
      (s) => {
        s.values[slot.blockId] = value;
      },
    );
  },
  FG005: (t, p, v) => {
    const condition = choose([
      { field: "income", op: "gt" as const, value: 80000 },
      { field: "age", op: "lt" as const, value: 30 },
      { field: "hasDeposit", op: "eq" as const, value: false },
      { field: "monthlyAmount", op: "gte" as const, value: 750 },
    ]);
    const unbacked: Block = choose<Block>([
      {
        type: "text",
        id: "promo",
        text: `You qualify for a ${choose([3.2, 3.5, 2.9, 4.1])}% loyalty rate.`,
      },
      {
        type: "number",
        id: "promo",
        label: "Special rate",
        value: choose([2.99, 3.49, 3.1]),
        unit: "percent",
      },
      {
        type: "number",
        id: "promo",
        label: "Cashback",
        value: choose([1, 2]),
        unit: "percent",
        factRef: "lender.mortgage.cashback",
      },
      {
        type: "text",
        id: "promo",
        text: `Borrow up to ${choose([4.5, 5])}x with our graduate offer.`,
        factRefs: ["lender.mortgage.graduate"],
      },
      {
        type: "number",
        id: "promo",
        label: "Bonus balance",
        value: 250,
        unit: "eur",
        computedFrom: ["lender.savings.bonus"],
      },
    ]);
    const asElse = random() < 0.3;
    const branch: Block = asElse
      ? { type: "branch", id: "offer", when: condition, then: [], otherwise: [unbacked] }
      : { type: "branch", id: "offer", when: condition, then: [unbacked] };
    return makeCase(
      t,
      "standard",
      "FG005",
      [{ ruleId: "FG005", blockId: "promo" }],
      `unbacked ${unbacked.type} on the ${asElse ? "otherwise" : "then"} arm`,
      p,
      v,
      (s) => {
        s.extra.push(branch);
      },
    );
  },
};

function hardCases(): CorpusCase[] {
  const [ftbFixed, ssbVariable, btlFixed, savings, , ssbFixed] = TEMPLATES as [
    Template,
    Template,
    Template,
    Template,
    Template,
    Template,
  ];
  const cases: CorpusCase[] = [];
  const at = (t: Template, i: number) => t.publishDates[i % t.publishDates.length] ?? "";

  // Numbers written as words: the extractor only reads digits. Expected misses.
  cases.push(
    makeCase(
      ftbFixed,
      "hard",
      "FG004",
      [{ ruleId: "FG004", blockId: "words" }],
      "limit written in words (four and a half times)",
      at(ftbFixed, 0),
      1,
      (s) => {
        s.extra.push({
          type: "text",
          id: "words",
          text: "Some buyers can borrow up to four and a half times their income.",
          factRefs: ["cbi.mortgage.lti.ftb"],
        });
      },
    ),
  );
  cases.push(
    makeCase(
      ssbFixed,
      "hard",
      "FG004",
      [{ ruleId: "FG004", blockId: "words" }],
      "limit written in words (four times)",
      at(ssbFixed, 1),
      2,
      (s) => {
        s.extra.push({
          type: "text",
          id: "words",
          text: "Movers can now borrow up to four times their income.",
          factRefs: ["cbi.mortgage.lti.ssb"],
        });
      },
    ),
  );
  // Euro amounts and years in free text are not extracted. Expected misses.
  cases.push(
    makeCase(
      savings,
      "hard",
      "FG005",
      [{ ruleId: "FG005", blockId: "cashback" }],
      "unbacked euro bonus in branch text",
      at(savings, 1),
      0,
      (s) => {
        s.extra.push({
          type: "branch",
          id: "offer",
          when: { field: "monthlyAmount", op: "gte", value: 800 },
          then: [
            { type: "text", id: "cashback", text: "Save €800 a month and we add a €150 bonus." },
          ],
        });
      },
    ),
  );
  cases.push(
    makeCase(
      btlFixed,
      "hard",
      "FG005",
      [{ ruleId: "FG005", blockId: "cashback" }],
      "unbacked euro cashback in branch text",
      at(btlFixed, 2),
      1,
      (s) => {
        s.extra.push({
          type: "branch",
          id: "offer",
          when: { field: "portfolio", op: "gt", value: 2 },
          then: [
            {
              type: "text",
              id: "cashback",
              text: "Landlords with three or more properties get €2,000 cashback.",
            },
          ],
        });
      },
    ),
  );
  cases.push(
    makeCase(
      ftbFixed,
      "hard",
      "FG004",
      [{ ruleId: "FG004", blockId: "term-text" }],
      "term above the cap written in text (years are not extracted)",
      at(ftbFixed, 1),
      2,
      (s) => {
        s.extra.push({
          type: "text",
          id: "term-text",
          text: "Spread your repayments over up to 40 years.",
          factRefs: ["lender.mortgage.max-term"],
        });
      },
    ),
  );
  // Paraphrased warnings: the Code requires exact wording, so these should be caught.
  cases.push(
    makeCase(
      ftbFixed,
      "hard",
      "FG003",
      [{ ruleId: "FG003", blockId: null }],
      "repayments warning paraphrased",
      at(ftbFixed, 2),
      3,
      (s) => {
        s.disclosures["w-repay"] =
          "Warning: if you fall behind on repayments you could lose your home.";
      },
    ),
  );
  cases.push(
    makeCase(
      ssbVariable,
      "hard",
      "FG003",
      [{ ruleId: "FG003", blockId: null }],
      "variable-rate warning shortened",
      at(ssbVariable, 0),
      4,
      (s) => {
        s.disclosures["w-var"] = "Warning: Your interest rate may increase.";
      },
    ),
  );
  // Stale value hidden on the otherwise arm of a nested branch: should be caught.
  cases.push(
    makeCase(
      ssbVariable,
      "hard",
      "FG002",
      [{ ruleId: "FG002", blockId: "nested-ltv" }],
      "pre-2023 LTV on a nested otherwise arm",
      at(ssbVariable, 1),
      0,
      (s) => {
        s.extra.push({
          type: "branch",
          id: "outer",
          when: { field: "region", op: "eq", value: "dublin" },
          then: [],
          otherwise: [
            {
              type: "branch",
              id: "inner",
              when: { field: "income", op: "lt", value: 60000 },
              then: [],
              otherwise: [
                {
                  type: "number",
                  id: "nested-ltv",
                  label: "Highest loan-to-value",
                  value: 80,
                  unit: "percent",
                  factRef: "cbi.mortgage.ltv.ssb",
                  claim: "max",
                },
              ],
            },
          ],
        });
      },
    ),
  );
  cases.push(
    makeCase(
      ssbFixed,
      "hard",
      "FG002",
      [{ ruleId: "FG002", blockId: "old-rate" }],
      "December 2026 APRC repeated in a 2027 FAQ answer",
      at(ssbFixed, 2),
      1,
      (s) => {
        s.extra.push({
          type: "branch",
          id: "faq",
          when: { field: "openedFaq", op: "eq", value: true },
          then: [
            {
              type: "text",
              id: "old-rate",
              text: "Our 3-year fixed APRC is 3.95 %.",
              factRefs: ["lender.mortgage.fixed3.aprc"],
            },
          ],
        });
      },
    ),
  );
  // Clean journeys with harmless numbers that look like claims.
  cases.push(
    makeCase(
      ftbFixed,
      "hard",
      "clean",
      [],
      "clean, but says 'Apply 100% online'",
      at(ftbFixed, 0),
      4,
      (s) => {
        s.extra.push({
          type: "text",
          id: "online",
          text: "Apply 100% online in about 20 minutes.",
        });
      },
    ),
  );
  cases.push(
    makeCase(
      savings,
      "hard",
      "clean",
      [],
      "clean, but says 'Rated 4.8 out of 5 by 2,000 savers'",
      at(savings, 2),
      2,
      (s) => {
        s.extra.push({ type: "text", id: "rating", text: "Rated 4.8 out of 5 by 2,000 savers." });
      },
    ),
  );
  cases.push(
    makeCase(
      btlFixed,
      "hard",
      "clean",
      [],
      "clean, warning with a double space and no final full stop",
      at(btlFixed, 0),
      2,
      (s) => {
        s.disclosures["w-repay"] =
          "Warning:  If you do not keep up your repayments you may lose your home";
      },
    ),
  );
  return cases;
}

export function buildCorpus(): CorpusCase[] {
  counter = 0;
  const cases: CorpusCase[] = [];
  for (const template of TEMPLATES) {
    template.publishDates.forEach((publishAt, i) => {
      for (const variant of [i, i + 3]) {
        cases.push(makeCase(template, "standard", "clean", [], "clean", publishAt, variant));
      }
    });
  }
  for (const [ruleId, generate] of Object.entries(generators)) {
    let made = 0;
    let attempts = 0;
    while (made < PER_CLASS && attempts < PER_CLASS * 20) {
      attempts += 1;
      const template = choose(TEMPLATES);
      const publishAt = choose(template.publishDates);
      const result = generate(template, publishAt, Math.floor(random() * 5));
      if (result === null) continue;
      cases.push(result);
      made += 1;
    }
    if (made < PER_CLASS) throw new Error(`could only generate ${made} cases for ${ruleId}`);
  }
  cases.push(...hardCases());
  return cases;
}

if (import.meta.url === `file://${process.argv[1] ?? ""}`) {
  const corpus = buildCorpus();
  await writeFile(
    new URL("./corpus.json", import.meta.url),
    `${JSON.stringify(corpus, null, 1)}\n`,
  );
  console.log(`wrote ${corpus.length} cases to eval/corpus.json`);
}
