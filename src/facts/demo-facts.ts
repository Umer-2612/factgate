/**
 * Seed facts for the demo tenants.
 *
 * REGULATOR rows are real Irish rules, checked against the official sources
 * cited on each row (last checked 1 December 2026). Where a date or value could
 * not be checked it says so in `note`.
 *
 * LENDER rows belong to fictional lenders. Every rate is a made-up example and
 * is not any real lender's price.
 */
import type { FactKind, FactUnit, FactVersion } from "./types.js";

export const REGULATOR_TENANT_ID = "00000000-0000-4000-8000-000000000001";
export const DEMO_IE_TENANT_ID = "11111111-1111-4111-8111-111111111111";
export const DEMO_OTHER_TENANT_ID = "22222222-2222-4222-8222-222222222222";

export const TENANTS = [
  { id: REGULATOR_TENANT_ID, name: "Regulatory reference data (shared, read-only to lenders)" },
  { id: DEMO_IE_TENANT_ID, name: "Example Lender IE (fictional)" },
  { id: DEMO_OTHER_TENANT_ID, name: "Second Example Lender (fictional)" },
] as const;

export const SOURCES = {
  mortgageMeasures:
    "https://www.centralbank.ie/financial-system/financial-stability/macro-prudential-policy/mortgage-measures",
  framework2022:
    "https://www.centralbank.ie/docs/default-source/financial-system/financial-stability/macroprudential-policy/mortgage-measures/framework-macroprudential-mortgage-measures.pdf",
  cpc2025Part3:
    "https://www.centralbank.ie/regulation/consumer-protection/consumer-protection-code/section-48-regulations/part-3-consumer-banking--credit--arrears-and-certain-other-financial-arrangements",
  cpc2012Consolidated:
    "https://www.centralbank.ie/docs/default-source/regulation/consumer-protection/other-codes-of-conduct/unofficial-consolidation-of-the-consumer-protection-code.pdf",
} as const;

export interface SeedFact {
  tenantId: string;
  key: string;
  label: string;
  kind: FactKind;
  unit: FactUnit;
  value: number | string;
  appliesTo?: Record<string, string>;
  sourceUrl?: string;
  validFrom: string;
  validTo?: string;
  recordedFrom: string;
  recordedTo?: string;
  note?: string;
}

/** Lower bound used where we only know the value held "before 1 January 2023". */
const BEFORE_2023 = "2020-01-01T00:00:00Z";
const NOTE_BEFORE_2023 =
  "Value verified as the one in force immediately before 1 January 2023. The 2020-01-01 start date is a demo lower bound, not a verified date.";
const FRAMEWORK_2023 = "2023-01-01T00:00:00Z";
const FRAMEWORK_PUBLISHED = "2022-10-19T00:00:00Z";
const CPC_2025_IN_FORCE = "2026-03-24T00:00:00Z";
const CPC_2025_PUBLISHED = "2025-03-24T00:00:00Z";

const R = REGULATOR_TENANT_ID;
const mortgage = { product: "mortgage" };

export const REGULATOR_FACTS: SeedFact[] = [
  // Loan-to-income limits (Central Bank of Ireland mortgage measures)
  {
    tenantId: R,
    key: "cbi.mortgage.lti.ftb",
    label: "Loan-to-income limit, first-time buyers",
    kind: "cap",
    unit: "multiple",
    value: 3.5,
    sourceUrl: SOURCES.framework2022,
    validFrom: BEFORE_2023,
    validTo: FRAMEWORK_2023,
    recordedFrom: BEFORE_2023,
    note: NOTE_BEFORE_2023,
  },
  {
    tenantId: R,
    key: "cbi.mortgage.lti.ftb",
    label: "Loan-to-income limit, first-time buyers",
    kind: "cap",
    unit: "multiple",
    value: 4,
    sourceUrl: SOURCES.mortgageMeasures,
    validFrom: FRAMEWORK_2023,
    recordedFrom: FRAMEWORK_PUBLISHED,
  },
  {
    tenantId: R,
    key: "cbi.mortgage.lti.ssb",
    label: "Loan-to-income limit, second and subsequent buyers",
    kind: "cap",
    unit: "multiple",
    value: 3.5,
    sourceUrl: SOURCES.mortgageMeasures,
    validFrom: BEFORE_2023,
    recordedFrom: BEFORE_2023,
    note: "3.5x both before and after the 2023 recalibration. Start date is a demo lower bound.",
  },
  // Loan-to-value limits
  {
    tenantId: R,
    key: "cbi.mortgage.ltv.ftb",
    label: "Loan-to-value limit, first-time buyers",
    kind: "cap",
    unit: "percent",
    value: 90,
    sourceUrl: SOURCES.framework2022,
    validFrom: BEFORE_2023,
    recordedFrom: BEFORE_2023,
    note: "90% both before and after the 2023 recalibration. Start date is a demo lower bound.",
  },
  {
    tenantId: R,
    key: "cbi.mortgage.ltv.ssb",
    label: "Loan-to-value limit, second and subsequent buyers",
    kind: "cap",
    unit: "percent",
    value: 80,
    sourceUrl: SOURCES.framework2022,
    validFrom: BEFORE_2023,
    validTo: FRAMEWORK_2023,
    recordedFrom: BEFORE_2023,
    note: NOTE_BEFORE_2023,
  },
  {
    tenantId: R,
    key: "cbi.mortgage.ltv.ssb",
    label: "Loan-to-value limit, second and subsequent buyers",
    kind: "cap",
    unit: "percent",
    value: 90,
    sourceUrl: SOURCES.framework2022,
    validFrom: FRAMEWORK_2023,
    recordedFrom: FRAMEWORK_PUBLISHED,
  },
  {
    tenantId: R,
    key: "cbi.mortgage.ltv.btl",
    label: "Loan-to-value limit, buy-to-let",
    kind: "cap",
    unit: "percent",
    value: 70,
    sourceUrl: SOURCES.mortgageMeasures,
    validFrom: BEFORE_2023,
    recordedFrom: BEFORE_2023,
    note: "70% both before and after the 2023 recalibration. Start date is a demo lower bound.",
  },
  // Minimum deposits (the same rule as LTV, stated the way customers read it)
  {
    tenantId: R,
    key: "cbi.mortgage.deposit.ftb",
    label: "Minimum deposit, first-time buyers",
    kind: "floor",
    unit: "percent",
    value: 10,
    sourceUrl: SOURCES.mortgageMeasures,
    validFrom: FRAMEWORK_2023,
    recordedFrom: FRAMEWORK_PUBLISHED,
  },
  {
    tenantId: R,
    key: "cbi.mortgage.deposit.ssb",
    label: "Minimum deposit, second and subsequent buyers",
    kind: "floor",
    unit: "percent",
    value: 20,
    sourceUrl: SOURCES.framework2022,
    validFrom: BEFORE_2023,
    validTo: FRAMEWORK_2023,
    recordedFrom: BEFORE_2023,
    note: "Derived from the 80% LTV limit in force before 2023.",
  },
  {
    tenantId: R,
    key: "cbi.mortgage.deposit.ssb",
    label: "Minimum deposit, second and subsequent buyers",
    kind: "floor",
    unit: "percent",
    value: 10,
    sourceUrl: SOURCES.mortgageMeasures,
    validFrom: FRAMEWORK_2023,
    recordedFrom: FRAMEWORK_PUBLISHED,
  },
  {
    tenantId: R,
    key: "cbi.mortgage.deposit.btl",
    label: "Minimum deposit, buy-to-let",
    kind: "floor",
    unit: "percent",
    value: 30,
    sourceUrl: SOURCES.mortgageMeasures,
    validFrom: FRAMEWORK_2023,
    recordedFrom: FRAMEWORK_PUBLISHED,
  },
  // Allowances above the limits
  {
    tenantId: R,
    key: "cbi.mortgage.allowance.ftb",
    label: "Share of first-time buyer lending allowed above the limits",
    kind: "allowance",
    unit: "percent",
    value: 15,
    sourceUrl: SOURCES.mortgageMeasures,
    validFrom: FRAMEWORK_2023,
    recordedFrom: FRAMEWORK_PUBLISHED,
  },
  {
    tenantId: R,
    key: "cbi.mortgage.allowance.ssb",
    label: "Share of second and subsequent buyer lending allowed above the limits",
    kind: "allowance",
    unit: "percent",
    value: 15,
    sourceUrl: SOURCES.mortgageMeasures,
    validFrom: FRAMEWORK_2023,
    recordedFrom: FRAMEWORK_PUBLISHED,
  },
  {
    tenantId: R,
    key: "cbi.mortgage.allowance.btl",
    label: "Share of buy-to-let lending allowed above the limits",
    kind: "allowance",
    unit: "percent",
    value: 10,
    sourceUrl: SOURCES.mortgageMeasures,
    validFrom: FRAMEWORK_2023,
    recordedFrom: FRAMEWORK_PUBLISHED,
  },
  // Consumer Protection Code advertising warnings
  {
    tenantId: R,
    key: "cpc.mortgage.warning.repayments",
    label: "Repayments warning for residential mortgages",
    kind: "disclosure",
    unit: "text",
    value: "Warning: If you do not keep up your repayments you may lose your home.",
    appliesTo: mortgage,
    sourceUrl: SOURCES.cpc2025Part3,
    validFrom: BEFORE_2023,
    recordedFrom: BEFORE_2023,
    note: "Same wording in CPC 2012 provision 9.19 and Consumer Protection Regulations 2025, Regulation 194(2). Start date is a demo lower bound.",
  },
  {
    tenantId: R,
    key: "cpc.mortgage.warning.variable",
    label: "Variable-rate warning for mortgages",
    kind: "disclosure",
    unit: "text",
    value: "Warning: The cost of your monthly repayments may increase.",
    appliesTo: { product: "mortgage", rateType: "variable" },
    sourceUrl: SOURCES.cpc2012Consolidated,
    validFrom: BEFORE_2023,
    validTo: CPC_2025_IN_FORCE,
    recordedFrom: BEFORE_2023,
    note: "CPC 2012 provision 9.26. Replaced when the revised Code came into force on 24 March 2026.",
  },
  {
    tenantId: R,
    key: "cpc.mortgage.warning.variable",
    label: "Variable-rate warning for mortgages",
    kind: "disclosure",
    unit: "text",
    value:
      "Warning: Your interest rate may increase and the amount of your mortgage repayments may increase as a result.",
    appliesTo: { product: "mortgage", rateType: "variable" },
    sourceUrl: SOURCES.cpc2025Part3,
    validFrom: CPC_2025_IN_FORCE,
    recordedFrom: CPC_2025_PUBLISHED,
    note: "Consumer Protection Regulations 2025 (S.I. No. 81 of 2025), Regulation 194(4).",
  },
  {
    tenantId: R,
    key: "cpc.mortgage.warning.total-cost",
    label: "Total-cost and incentive warning for residential mortgages",
    kind: "disclosure",
    unit: "text",
    value:
      "Warning: You should consider the total cost of the mortgage and any applicable incentive included in a mortgage offer.",
    appliesTo: mortgage,
    sourceUrl: SOURCES.cpc2025Part3,
    validFrom: CPC_2025_IN_FORCE,
    recordedFrom: CPC_2025_PUBLISHED,
    note: "Regulation 194(3). Applied to every residential mortgage journey; that is our reading of 'including in respect of which it offers an incentive'.",
  },
  {
    tenantId: R,
    key: "cpc.loan.warning.fixed-early",
    label: "Early repayment charges warning for fixed-rate loans",
    kind: "disclosure",
    unit: "text",
    value: "Warning: You may have to pay charges if you pay off a fixed-rate loan early.",
    appliesTo: { product: "mortgage", rateType: "fixed" },
    sourceUrl: SOURCES.cpc2025Part3,
    validFrom: BEFORE_2023,
    recordedFrom: BEFORE_2023,
    note: "CPC 2012 provision 9.22 and Regulation 152 of the 2025 Regulations. Applying it to fixed-rate mortgages is our reading. Start date is a demo lower bound.",
  },
];

const L = DEMO_IE_TENANT_ID;

/** Fictional lender, fictional prices. */
export const DEMO_IE_FACTS: SeedFact[] = [
  {
    tenantId: L,
    key: "lender.mortgage.fixed3.aprc",
    label: "3-year fixed mortgage APRC (example)",
    kind: "rate",
    unit: "percent",
    value: 3.95,
    validFrom: "2026-01-01T00:00:00Z",
    validTo: "2026-12-15T00:00:00Z",
    recordedFrom: "2025-12-15T00:00:00Z",
  },
  {
    tenantId: L,
    key: "lender.mortgage.fixed3.aprc",
    label: "3-year fixed mortgage APRC (example)",
    kind: "rate",
    unit: "percent",
    value: 3.85,
    validFrom: "2026-12-15T00:00:00Z",
    recordedFrom: "2026-11-20T00:00:00Z",
  },
  {
    tenantId: L,
    key: "lender.mortgage.fixed3.rate",
    label: "3-year fixed mortgage interest rate (example)",
    kind: "rate",
    unit: "percent",
    value: 3.8,
    validFrom: "2026-01-01T00:00:00Z",
    recordedFrom: "2025-12-15T00:00:00Z",
  },
  // Recorded wrongly at first and corrected later: the second time axis in action.
  {
    tenantId: L,
    key: "lender.mortgage.variable.aprc",
    label: "Standard variable mortgage APRC (example)",
    kind: "rate",
    unit: "percent",
    value: 4.4,
    validFrom: "2026-01-01T00:00:00Z",
    recordedFrom: "2025-12-15T00:00:00Z",
    recordedTo: "2026-02-10T00:00:00Z",
  },
  {
    tenantId: L,
    key: "lender.mortgage.variable.aprc",
    label: "Standard variable mortgage APRC (example)",
    kind: "rate",
    unit: "percent",
    value: 4.45,
    validFrom: "2026-01-01T00:00:00Z",
    recordedFrom: "2026-02-10T00:00:00Z",
  },
  {
    tenantId: L,
    key: "lender.mortgage.variable.rate",
    label: "Standard variable mortgage interest rate (example)",
    kind: "rate",
    unit: "percent",
    value: 4.3,
    validFrom: "2026-01-01T00:00:00Z",
    recordedFrom: "2025-12-15T00:00:00Z",
  },
  {
    tenantId: L,
    key: "lender.mortgage.max-term",
    label: "Maximum mortgage term (example)",
    kind: "cap",
    unit: "years",
    value: 35,
    validFrom: "2026-01-01T00:00:00Z",
    recordedFrom: "2025-12-15T00:00:00Z",
  },
  {
    tenantId: L,
    key: "lender.savings.regular.aer",
    label: "Regular saver AER (example)",
    kind: "rate",
    unit: "percent",
    value: 2.5,
    validFrom: "2026-01-01T00:00:00Z",
    validTo: "2026-07-01T00:00:00Z",
    recordedFrom: "2025-12-15T00:00:00Z",
  },
  {
    tenantId: L,
    key: "lender.savings.regular.aer",
    label: "Regular saver AER (example)",
    kind: "rate",
    unit: "percent",
    value: 2.25,
    validFrom: "2026-07-01T00:00:00Z",
    recordedFrom: "2026-06-01T00:00:00Z",
  },
  {
    tenantId: L,
    key: "lender.savings.regular.max-monthly",
    label: "Regular saver maximum monthly deposit (example)",
    kind: "cap",
    unit: "eur",
    value: 1000,
    validFrom: "2026-01-01T00:00:00Z",
    recordedFrom: "2025-12-15T00:00:00Z",
  },
];

export const DEMO_OTHER_FACTS: SeedFact[] = [
  {
    tenantId: DEMO_OTHER_TENANT_ID,
    key: "lender.mortgage.fixed3.aprc",
    label: "3-year fixed mortgage APRC (example)",
    kind: "rate",
    unit: "percent",
    value: 4.1,
    validFrom: "2026-01-01T00:00:00Z",
    recordedFrom: "2025-12-15T00:00:00Z",
  },
];

export const ALL_SEED_FACTS: SeedFact[] = [
  ...REGULATOR_FACTS,
  ...DEMO_IE_FACTS,
  ...DEMO_OTHER_FACTS,
];

/** Turn seed rows into fact versions (ids are positions) for in-memory use. */
export function seedToVersions(seed: readonly SeedFact[]): FactVersion[] {
  return seed.map((fact, index) => ({
    id: String(index + 1),
    tenantId: fact.tenantId,
    key: fact.key,
    label: fact.label,
    kind: fact.kind,
    unit: fact.unit,
    valueNum: typeof fact.value === "number" ? fact.value : null,
    valueText: typeof fact.value === "string" ? fact.value : null,
    appliesTo: fact.appliesTo ?? {},
    sourceUrl: fact.sourceUrl ?? null,
    validFrom: new Date(fact.validFrom),
    validTo: fact.validTo === undefined ? null : new Date(fact.validTo),
    recordedFrom: new Date(fact.recordedFrom),
    recordedTo: fact.recordedTo === undefined ? null : new Date(fact.recordedTo),
  }));
}

/** What one tenant can see: its own facts plus the shared regulatory facts. */
export function visibleTo(
  tenantId: string,
  seed: readonly SeedFact[] = ALL_SEED_FACTS,
): SeedFact[] {
  return seed.filter((f) => f.tenantId === tenantId || f.tenantId === REGULATOR_TENANT_ID);
}
