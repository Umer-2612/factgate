import { createHash } from "node:crypto";
import pg from "pg";
import { ALL_SEED_FACTS, TENANTS, type SeedFact } from "../facts/demo-facts.js";
import { OWNER_ROLE, SCHEMA } from "./migrate.js";

export function sha256(text: string): Buffer {
  return createHash("sha256").update(text, "utf8").digest();
}

/**
 * Load demo tenants and facts. Runs as factgate_owner, which is still subject to
 * RLS (FORCE), so it sets the tenant before writing each tenant's facts.
 * Re-running is a no-op: tenants are upserted and facts are only loaded once.
 */
export async function seed(
  adminUrl: string,
  apiKeys: Record<string, string>,
  facts: readonly SeedFact[] = ALL_SEED_FACTS,
): Promise<number> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query(`SET ROLE ${OWNER_ROLE}`);
    await client.query(`SET search_path = ${SCHEMA}, public`);
    await client.query("BEGIN");
    for (const tenant of TENANTS) {
      const key = apiKeys[tenant.id];
      await client.query(
        `INSERT INTO tenants (id, name, api_key_sha256) VALUES ($1, $2, $3)
         ON CONFLICT (id) DO NOTHING`,
        [tenant.id, tenant.name, key === undefined ? null : sha256(key)],
      );
    }
    let inserted = 0;
    for (const tenant of TENANTS) {
      await client.query("SELECT set_config('factgate.tenant_id', $1, true)", [tenant.id]);
      const existing = await client.query("SELECT 1 FROM facts WHERE tenant_id = $1 LIMIT 1", [
        tenant.id,
      ]);
      if (existing.rowCount !== 0) continue;
      for (const fact of facts.filter((f) => f.tenantId === tenant.id)) {
        await client.query(
          `INSERT INTO facts (tenant_id, fact_key, label, kind, unit, value_num, value_text, applies_to, source_url, valid, recorded)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, tstzrange($10, $11, '[)'), tstzrange($12, $13, '[)'))`,
          [
            fact.tenantId,
            fact.key,
            fact.label,
            fact.kind,
            fact.unit,
            typeof fact.value === "number" ? fact.value : null,
            typeof fact.value === "string" ? fact.value : null,
            JSON.stringify(fact.appliesTo ?? {}),
            fact.sourceUrl ?? null,
            fact.validFrom,
            fact.validTo ?? null,
            fact.recordedFrom,
            fact.recordedTo ?? null,
          ],
        );
        inserted += 1;
      }
    }
    await client.query("COMMIT");
    return inserted;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}
