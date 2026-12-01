import { extract } from "../journey/extract.js";
import type { Journey } from "../journey/schema.js";
import type { FactSnapshot, FactSource, FactVersion } from "../facts/types.js";
import { checkClaim, checkComputed } from "./claims.js";
import { checkDisclosures } from "./disclosures.js";
import { formatDate, formatFact } from "./format.js";
import type { Finding, GateReport } from "./types.js";

/** Warn when a fact the journey uses changes within this many days of going live. */
export const EXPIRY_WARNING_DAYS = 30;
const DAY_MS = 86_400_000;

/** Every fact key the journey mentions, so they can be loaded in one query. */
export function referencedKeys(journey: Journey): string[] {
  const { claims, computed } = extract(journey);
  const keys = new Set<string>();
  for (const claim of claims) {
    if (claim.factRef !== undefined) keys.add(claim.factRef);
    for (const ref of claim.candidateRefs) keys.add(ref);
  }
  for (const figure of computed) for (const key of figure.factKeys) keys.add(key);
  return [...keys].sort();
}

function expiryWarnings(used: FactVersion[], snapshot: FactSnapshot): Finding[] {
  const horizon = snapshot.validAt.getTime() + EXPIRY_WARNING_DAYS * DAY_MS;
  return used
    .filter((fact) => fact.validTo !== null && fact.validTo.getTime() <= horizon)
    .map((fact) => ({
      ruleId: "FG006" as const,
      severity: "warning" as const,
      location: null,
      factKey: fact.key,
      expected: formatFact(fact),
      message: `"${fact.label}" (${formatFact(fact)}) stops applying on ${formatDate(fact.validTo ?? snapshot.validAt)}, within ${EXPIRY_WARNING_DAYS} days of this journey going live. Plan an update.`,
    }));
}

/** Pure rules: no I/O, same input gives the same report. */
export function evaluate(journey: Journey, snapshot: FactSnapshot): GateReport {
  const extraction = extract(journey);
  const findings: Finding[] = [];
  const used = new Map<string, FactVersion>();
  const remember = (facts: FactVersion[]) => {
    for (const fact of facts) used.set(fact.id, fact);
  };

  for (const claim of extraction.claims) {
    const result = checkClaim(claim, snapshot);
    findings.push(...result.findings);
    remember(result.used);
  }
  for (const figure of extraction.computed) {
    const result = checkComputed(figure, snapshot);
    findings.push(...result.findings);
    remember(result.used);
  }
  const disclosures = checkDisclosures(journey, extraction, snapshot);
  findings.push(...disclosures.findings);
  remember(disclosures.used);

  const usedFacts = [...used.values()];
  findings.push(...expiryWarnings(usedFacts, snapshot));

  return {
    decision: findings.some((f) => f.severity === "error") ? "block" : "pass",
    findings,
    factVersionIds: usedFacts.map((f) => f.id).sort((a, b) => Number(a) - Number(b)),
  };
}

export async function gateJourney(
  journey: Journey,
  facts: FactSource,
  knownAt: Date,
): Promise<{ report: GateReport; snapshot: FactSnapshot }> {
  const snapshot = await facts.snapshot(
    referencedKeys(journey),
    new Date(journey.publishAt),
    knownAt,
  );
  return { report: evaluate(journey, snapshot), snapshot };
}
