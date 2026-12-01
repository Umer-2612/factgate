export const FACT_KINDS = ["cap", "floor", "rate", "allowance", "disclosure"] as const;
/**
 * cap: an upper limit (a journey may not promise more), e.g. loan-to-income 4x.
 * floor: a lower limit (a journey may not ask for less), e.g. minimum deposit 10%.
 * rate: a price the lender sets, e.g. 3.95% APRC.
 * allowance: share of lending allowed above the limits.
 * disclosure: warning text that must appear word for word.
 */
export type FactKind = (typeof FACT_KINDS)[number];

export const FACT_UNITS = ["percent", "multiple", "eur", "years", "text"] as const;
export type FactUnit = (typeof FACT_UNITS)[number];

/** One row of the bitemporal facts table. */
export interface FactVersion {
  id: string;
  tenantId: string;
  key: string;
  label: string;
  kind: FactKind;
  unit: FactUnit;
  valueNum: number | null;
  valueText: string | null;
  /** Journey attributes this fact applies to, e.g. { product: "mortgage", rateType: "variable" }. */
  appliesTo: Record<string, string>;
  sourceUrl: string | null;
  /** Valid time: when the fact is true in the world. validTo null = open ended. */
  validFrom: Date;
  validTo: Date | null;
  /** Recorded time: when we believed it. recordedTo null = still believed. */
  recordedFrom: Date;
  recordedTo: Date | null;
}

/** Everything the rules need, read once per gate run. */
export interface FactSnapshot {
  /** Valid-time instant the journey is checked at (its publish date). */
  validAt: Date;
  /** Recorded-time instant: what we knew at this moment. */
  knownAt: Date;
  /** The version of each fact in force at validAt, as known at knownAt. */
  current: Map<string, FactVersion>;
  /** Every version of the referenced facts, on both time axes. */
  history: FactVersion[];
  /** Disclosure facts in force at validAt (applicability is filtered by the rules). */
  disclosures: FactVersion[];
}

export interface FactSource {
  snapshot(keys: string[], validAt: Date, knownAt: Date): Promise<FactSnapshot>;
}

function contains(from: Date, to: Date | null, instant: Date): boolean {
  return from.getTime() <= instant.getTime() && (to === null || instant.getTime() < to.getTime());
}

export function isValidAt(fact: FactVersion, instant: Date): boolean {
  return contains(fact.validFrom, fact.validTo, instant);
}

export function wasKnownAt(fact: FactVersion, instant: Date): boolean {
  return contains(fact.recordedFrom, fact.recordedTo, instant);
}

/**
 * The same as-of logic the SQL runs, done in memory. Used by unit tests and the
 * offline evaluation so the rules can run without a database.
 */
export class InMemoryFactSource implements FactSource {
  constructor(private readonly versions: readonly FactVersion[]) {}

  snapshot(keys: string[], validAt: Date, knownAt: Date): Promise<FactSnapshot> {
    const wanted = new Set(keys);
    const asOf = this.versions.filter((f) => isValidAt(f, validAt) && wasKnownAt(f, knownAt));
    const current = new Map(asOf.filter((f) => wanted.has(f.key)).map((f) => [f.key, f]));
    const disclosures = asOf.filter((f) => f.kind === "disclosure");
    const disclosureKeys = new Set(
      this.versions.filter((f) => f.kind === "disclosure").map((f) => f.key),
    );
    const history = this.versions.filter((f) => wanted.has(f.key) || disclosureKeys.has(f.key));
    return Promise.resolve({ validAt, knownAt, current, history, disclosures });
  }
}
