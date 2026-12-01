/**
 * Runs three example journeys through the gate for the fictional Irish lender
 * and prints the reviewer report. Needs DATABASE_URL (the app role) and a
 * migrated, seeded database (`npm run db:setup`).
 */
import { readFile } from "node:fs/promises";
import pg from "pg";
import { shownOn } from "../src/audit/pg-audit.js";
import { requireEnv } from "../src/config.js";
import { withTenant } from "../src/db/tenant.js";
import { DEMO_IE_TENANT_ID } from "../src/facts/demo-facts.js";
import { runGate } from "../src/gate/service.js";
import { parseJourney } from "../src/journey/schema.js";

const EXAMPLES = ["ftb-fixed-clean", "variable-old-warning", "savings-unbacked-branch"];
const pool = new pg.Pool({ connectionString: requireEnv("DATABASE_URL"), max: 2 });

try {
  for (const name of EXAMPLES) {
    const parsed = parseJourney(JSON.parse(await readFile(`examples/${name}.json`, "utf8")));
    if (!parsed.ok) throw new Error(`${name}: ${JSON.stringify(parsed.issues)}`);
    const result = await runGate(pool, DEMO_IE_TENANT_ID, parsed.journey);
    console.log(
      `\n${parsed.journey.title} (${name}.json): ${result.decision.toUpperCase()}  [audit #${result.auditId}]`,
    );
    for (const finding of result.findings)
      console.log(`  ${finding.ruleId} ${finding.severity}: ${finding.message}`);
    if (result.findings.length === 0)
      console.log(`  no findings; ${result.factVersionIds.length} fact versions recorded`);
  }
  const shown = await withTenant(pool, DEMO_IE_TENANT_ID, (c) =>
    shownOn(c, "ftb-affordability", new Date("2027-01-11T00:00:00Z")),
  );
  console.log("\nWhat customers saw in ftb-affordability on 11 January 2027:");
  console.log(
    `  version ${shown?.journeyVersion ?? "none"}, decision #${shown?.decisionId ?? "-"}`,
  );
  for (const fact of shown?.facts ?? []) {
    console.log(
      `  ${fact.key} = ${fact.valueUsed.slice(0, 60)}${fact.stillInForceOnDate ? "" : "  (no longer in force on that date)"}`,
    );
  }
} finally {
  await pool.end();
}
