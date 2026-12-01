import type { Extraction } from "../journey/extract.js";
import { describeLocation, normaliseText } from "../journey/extract.js";
import type { Journey } from "../journey/schema.js";
import type { FactSnapshot, FactVersion } from "../facts/types.js";
import { supersededVersions } from "./claims.js";
import { formatDate, formatValidity } from "./format.js";
import type { Finding } from "./types.js";

export function appliesTo(fact: FactVersion, journey: Journey): boolean {
  const attributes: Record<string, string | undefined> = {
    product: journey.product,
    rateType: journey.rateType,
    borrowerType: journey.borrowerType,
  };
  return Object.entries(fact.appliesTo).every(([field, wanted]) => attributes[field] === wanted);
}

function includesText(haystack: Iterable<string>, needle: string): boolean {
  for (const text of haystack) if (text.includes(needle)) return true;
  return false;
}

export interface DisclosureCheck {
  findings: Finding[];
  used: FactVersion[];
}

export function checkDisclosures(
  journey: Journey,
  extraction: Extraction,
  snapshot: FactSnapshot,
): DisclosureCheck {
  const findings: Finding[] = [];
  const required = snapshot.disclosures.filter(
    (fact) => appliesTo(fact, journey) && fact.valueText !== null,
  );
  const allTexts = extraction.texts.map((t) => ({ ...t, normalised: normaliseText(t.text) }));

  for (const fact of required) {
    const wanted = normaliseText(fact.valueText ?? "");
    if (includesText(extraction.alwaysShownTexts, wanted)) continue;

    const oldWording = supersededVersions(snapshot, fact.key, fact)
      .filter((v) => v.valueText !== null && normaliseText(v.valueText) !== wanted)
      .map((v) => ({
        version: v,
        hit: allTexts.find((t) => t.normalised.includes(normaliseText(v.valueText ?? ""))),
      }))
      .find((entry) => entry.hit !== undefined);

    if (oldWording?.hit !== undefined) {
      findings.push({
        ruleId: "FG002",
        severity: "error",
        location: oldWording.hit.location,
        factKey: fact.key,
        expected: fact.valueText ?? undefined,
        found: oldWording.hit.text,
        message: `At ${describeLocation(oldWording.hit.location)} the journey uses an old version of "${fact.label}" (the wording in force ${formatValidity(oldWording.version)}). From ${formatDate(fact.validFrom)} the required wording is: "${fact.valueText ?? ""}"`,
      });
      continue;
    }

    const partial = allTexts.find((t) => t.normalised.includes(wanted));
    findings.push({
      ruleId: "FG003",
      severity: "error",
      location: partial?.location ?? null,
      factKey: fact.key,
      expected: fact.valueText ?? undefined,
      message:
        partial !== undefined
          ? `"${fact.label}" appears only at ${describeLocation(partial.location)}, so some customers never see it. It must be shown to everyone: "${fact.valueText ?? ""}"`
          : `The journey is missing "${fact.label}". It must include, word for word: "${fact.valueText ?? ""}"`,
    });
  }
  return { findings, used: required };
}
