import type { Location } from "../journey/extract.js";

export const RULES = {
  FG001: {
    name: "number-mismatch",
    summary: "A number does not match the fact in force on the publish date",
  },
  FG002: {
    name: "stale-fact",
    summary: "A number or warning matches a fact version that has been superseded",
  },
  FG003: {
    name: "missing-disclosure",
    summary: "A required warning is missing, or not shown to every customer",
  },
  FG004: {
    name: "exceeds-regulatory-limit",
    summary: "A stated limit is looser than the regulatory limit",
  },
  FG005: { name: "unbacked-number", summary: "A number customers can see has no fact behind it" },
  FG006: {
    name: "fact-expiring",
    summary: "A fact the journey relies on changes soon after publish",
  },
} as const;

export type RuleId = keyof typeof RULES;
export type Severity = "error" | "warning";

export interface Finding {
  ruleId: RuleId;
  severity: Severity;
  /** null when the finding is about the journey as a whole (e.g. a missing warning). */
  location: Location | null;
  /** Plain-English explanation for a reviewer who is not an engineer. */
  message: string;
  factKey?: string | undefined;
  expected?: string | undefined;
  found?: string | undefined;
}

export interface GateReport {
  decision: "pass" | "block";
  findings: Finding[];
  /** Ids of the fact versions the decision relied on. */
  factVersionIds: string[];
}
