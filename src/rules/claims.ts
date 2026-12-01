import type { Claim, ComputedFigure } from "../journey/extract.js";
import { describeLocation } from "../journey/extract.js";
import type { FactSnapshot, FactVersion } from "../facts/types.js";
import { formatDate, formatFact, formatValidity, formatValue } from "./format.js";
import type { Finding } from "./types.js";

const PRECISION = 1e-6;

export function sameNumber(a: number, b: number): boolean {
  return Math.abs(a - b) < PRECISION;
}

/** Versions of a fact that are no longer the answer for this snapshot. */
export function supersededVersions(
  snapshot: FactSnapshot,
  key: string,
  current: FactVersion | undefined,
): FactVersion[] {
  const validAt = snapshot.validAt.getTime();
  const knownAt = snapshot.knownAt.getTime();
  return snapshot.history.filter((fact) => {
    if (fact.key !== key || fact.id === current?.id) return false;
    if (fact.recordedFrom.getTime() > knownAt) return false;
    const endedEarlier = fact.validTo !== null && fact.validTo.getTime() <= validAt;
    const corrected =
      fact.recordedTo !== null &&
      fact.recordedTo.getTime() <= knownAt &&
      fact.validFrom.getTime() <= validAt &&
      (fact.validTo === null || validAt < fact.validTo.getTime());
    return endedEarlier || corrected;
  });
}

function describeSuperseded(fact: FactVersion): string {
  if (fact.recordedTo !== null && (fact.validTo === null || fact.recordedTo < fact.validTo)) {
    return `a value recorded on ${formatDate(fact.recordedFrom)} and corrected on ${formatDate(fact.recordedTo)}`;
  }
  return `the value in force ${formatValidity(fact)}`;
}

export interface ClaimCheck {
  findings: Finding[];
  used: FactVersion[];
}

function unbacked(claim: Claim, why: string): Finding {
  const shownOnlyOnBranch = claim.location.conditions.length > 0;
  const who = shownOnlyOnBranch ? "Some customers" : "Customers";
  return {
    ruleId: "FG005",
    severity: "error",
    location: claim.location,
    message: `${who} will see "${claim.raw}" at ${describeLocation(claim.location)}, but ${why} Nobody can show where this number comes from.`,
    found: claim.raw,
    factKey: claim.factRef,
  };
}

function exceedsLimit(claim: Claim, fact: FactVersion): boolean {
  if (fact.valueNum === null) return false;
  if (fact.kind === "cap") return claim.kind !== "min" && claim.value > fact.valueNum + PRECISION;
  if (fact.kind === "floor") return claim.kind !== "max" && claim.value < fact.valueNum - PRECISION;
  return false;
}

export function checkClaim(claim: Claim, snapshot: FactSnapshot): ClaimCheck {
  const refs = claim.factRef !== undefined ? [claim.factRef] : claim.candidateRefs;
  if (refs.length === 0) {
    return { findings: [unbacked(claim, "it is not linked to any fact.")], used: [] };
  }

  const candidates = refs
    .map((key) => snapshot.current.get(key))
    .filter((fact): fact is FactVersion => fact !== undefined && fact.unit === claim.unit);

  if (candidates.length === 0) {
    const why =
      claim.factRef !== undefined
        ? `the fact it cites ("${claim.factRef}") is not in force on ${formatDate(snapshot.validAt)} for this kind of number.`
        : `none of the facts the sentence cites (${refs.join(", ")}) is a ${claim.unit} figure in force on ${formatDate(snapshot.validAt)}.`;
    return { findings: [unbacked(claim, why)], used: [] };
  }

  const exact = candidates.find(
    (fact) => fact.valueNum !== null && sameNumber(fact.valueNum, claim.value),
  );
  if (exact !== undefined) return { findings: [], used: [exact] };

  for (const fact of candidates) {
    const old = supersededVersions(snapshot, fact.key, fact).find(
      (version) => version.valueNum !== null && sameNumber(version.valueNum, claim.value),
    );
    if (old !== undefined) {
      return {
        used: [fact],
        findings: [
          {
            ruleId: "FG002",
            severity: "error",
            location: claim.location,
            factKey: fact.key,
            expected: formatFact(fact),
            found: claim.raw,
            message: `At ${describeLocation(claim.location)} the journey shows ${formatValue(claim.value, claim.unit)} for "${fact.label}". That is ${describeSuperseded(old)}. On ${formatDate(snapshot.validAt)} the figure is ${formatFact(fact)}.`,
          },
        ],
      };
    }
  }

  const [fact] = candidates as [FactVersion, ...FactVersion[]];
  if (exceedsLimit(claim, fact)) {
    const direction = fact.kind === "cap" ? "more than" : "less than";
    return {
      used: [fact],
      findings: [
        {
          ruleId: "FG004",
          severity: "error",
          location: claim.location,
          factKey: fact.key,
          expected: formatFact(fact),
          found: claim.raw,
          message: `At ${describeLocation(claim.location)} the journey offers ${formatValue(claim.value, claim.unit)}, which is ${direction} the limit for "${fact.label}" of ${formatFact(fact)}. A customer could be promised something the lender cannot give.`,
        },
      ],
    };
  }

  return {
    used: [fact],
    findings: [
      {
        ruleId: "FG001",
        severity: "error",
        location: claim.location,
        factKey: fact.key,
        expected: formatFact(fact),
        found: claim.raw,
        message: `At ${describeLocation(claim.location)} the journey shows ${formatValue(claim.value, claim.unit)} for "${fact.label}", but the figure in force on ${formatDate(snapshot.validAt)} is ${formatFact(fact)}.`,
      },
    ],
  };
}

export function checkComputed(figure: ComputedFigure, snapshot: FactSnapshot): ClaimCheck {
  const used: FactVersion[] = [];
  const findings: Finding[] = [];
  for (const key of figure.factKeys) {
    const fact = snapshot.current.get(key);
    if (fact === undefined) {
      findings.push({
        ruleId: "FG005",
        severity: "error",
        location: figure.location,
        factKey: key,
        message: `"${figure.label}" at ${describeLocation(figure.location)} is calculated from "${key}", but that fact is not in force on ${formatDate(snapshot.validAt)}. The result cannot be traced to a real figure.`,
      });
    } else {
      used.push(fact);
    }
  }
  return { findings, used };
}
