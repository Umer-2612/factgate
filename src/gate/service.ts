import type { Pool } from "pg";
import { recordDecision, saveJourney } from "../audit/pg-audit.js";
import { withTenant } from "../db/tenant.js";
import { snapshotFacts } from "../facts/pg-facts.js";
import type { Journey } from "../journey/schema.js";
import { evaluate, referencedKeys } from "../rules/engine.js";
import type { GateReport } from "../rules/types.js";

export interface GateResult extends GateReport {
  journeyId: string;
  journeyVersion: number;
  publishAt: string;
  knownAt: string;
  auditId: string;
  auditHash: string;
}

/**
 * Check a journey and record the decision, in one transaction: the facts the
 * rules saw, the journey version and the audit row commit together or not at all.
 */
export async function runGate(
  pool: Pool,
  tenantId: string,
  journey: Journey,
  knownAt: Date = new Date(),
): Promise<GateResult> {
  return withTenant(pool, tenantId, async (client) => {
    const snapshot = await snapshotFacts(
      client,
      referencedKeys(journey),
      new Date(journey.publishAt),
      knownAt,
    );
    const report = evaluate(journey, snapshot);
    await saveJourney(client, journey);
    const audit = await recordDecision(client, journey, report, knownAt);
    return {
      ...report,
      journeyId: journey.id,
      journeyVersion: journey.version,
      publishAt: journey.publishAt,
      knownAt: knownAt.toISOString(),
      auditId: audit.id,
      auditHash: audit.rowHash,
    };
  });
}
