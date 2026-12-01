import type { Pool, PoolClient } from "pg";
import { withTenant } from "../db/tenant.js";
import type { FactKind, FactSnapshot, FactSource, FactUnit, FactVersion } from "./types.js";

interface FactRow {
  id: string;
  tenant_id: string;
  fact_key: string;
  label: string;
  kind: FactKind;
  unit: FactUnit;
  value_num: string | null;
  value_text: string | null;
  applies_to: Record<string, string>;
  source_url: string | null;
  valid_from: Date;
  valid_to: Date | null;
  recorded_from: Date;
  recorded_to: Date | null;
}

const COLUMNS = `
  id::text, tenant_id::text, fact_key, label, kind, unit, value_num::text, value_text, applies_to, source_url,
  lower(valid) AS valid_from, upper(valid) AS valid_to,
  lower(recorded) AS recorded_from, upper(recorded) AS recorded_to`;

function toFact(row: FactRow): FactVersion {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    key: row.fact_key,
    label: row.label,
    kind: row.kind,
    unit: row.unit,
    valueNum: row.value_num === null ? null : Number(row.value_num),
    valueText: row.value_text,
    appliesTo: row.applies_to,
    sourceUrl: row.source_url,
    validFrom: row.valid_from,
    validTo: row.valid_to,
    recordedFrom: row.recorded_from,
    recordedTo: row.recorded_to,
  };
}

/** What was true at valid time $1, as we knew it at recorded time $2. RLS limits rows to the tenant and the regulator. */
export const AS_OF_SQL = `
SELECT ${COLUMNS}
  FROM facts
 WHERE valid @> $1::timestamptz
   AND recorded @> $2::timestamptz
   AND (fact_key = ANY($3::text[]) OR kind = 'disclosure')
 ORDER BY fact_key`;

const HISTORY_SQL = `
SELECT ${COLUMNS}
  FROM facts
 WHERE fact_key = ANY($1::text[]) OR kind = 'disclosure'
 ORDER BY fact_key, lower(valid), lower(recorded)`;

export async function snapshotFacts(
  client: PoolClient,
  keys: string[],
  validAt: Date,
  knownAt: Date,
): Promise<FactSnapshot> {
  const asOf = (await client.query<FactRow>(AS_OF_SQL, [validAt, knownAt, keys])).rows.map(toFact);
  const history = (await client.query<FactRow>(HISTORY_SQL, [keys])).rows.map(toFact);
  const wanted = new Set(keys);
  return {
    validAt,
    knownAt,
    current: new Map(asOf.filter((f) => wanted.has(f.key)).map((f) => [f.key, f])),
    history,
    disclosures: asOf.filter((f) => f.kind === "disclosure"),
  };
}

export async function factsAsOf(
  client: PoolClient,
  keys: string[],
  validAt: Date,
  knownAt: Date,
): Promise<FactVersion[]> {
  return (await client.query<FactRow>(AS_OF_SQL, [validAt, knownAt, keys])).rows.map(toFact);
}

export async function factHistory(client: PoolClient, key: string): Promise<FactVersion[]> {
  const sql = `SELECT ${COLUMNS} FROM facts WHERE fact_key = $1 ORDER BY lower(recorded), lower(valid)`;
  return (await client.query<FactRow>(sql, [key])).rows.map(toFact);
}

export interface NewFact {
  key: string;
  label: string;
  kind: FactKind;
  unit: FactUnit;
  value: number | string;
  appliesTo?: Record<string, string> | undefined;
  sourceUrl?: string | undefined;
  validFrom: Date;
  validTo?: Date | null | undefined;
}

/**
 * Assert a fact value for a period of valid time, as of now.
 *
 * In one statement: close the recorded range of every row we currently believe
 * that overlaps the new period, re-insert the parts of those rows that fall
 * outside the period (multirange difference can leave a piece on each side),
 * then insert the new row. Old beliefs stay queryable with an earlier knownAt.
 * The overlap constraint is deferred to COMMIT because the three writes in one
 * statement have no guaranteed order.
 */
export const ASSERT_FACT_SQL = `
WITH period AS (
  SELECT tstzrange($7::timestamptz, $8::timestamptz, '[)') AS p
), closed AS (
  UPDATE facts f
     SET recorded = tstzrange(lower(f.recorded), now(), '[)')
    FROM period
   WHERE f.tenant_id = current_tenant_id()
     AND f.fact_key = $1
     AND upper_inf(f.recorded)
     AND f.valid && period.p
  RETURNING f.*
), remainders AS (
  INSERT INTO facts (tenant_id, fact_key, label, kind, unit, value_num, value_text, applies_to, source_url, valid)
  SELECT c.tenant_id, c.fact_key, c.label, c.kind, c.unit, c.value_num, c.value_text, c.applies_to, c.source_url,
         piece
    FROM closed c
   CROSS JOIN period
   CROSS JOIN LATERAL unnest(tstzmultirange(c.valid) - tstzmultirange(period.p)) AS piece
  RETURNING id
)
INSERT INTO facts (fact_key, label, kind, unit, value_num, value_text, applies_to, source_url, valid)
SELECT $1, $2, $3::fact_kind, $4::fact_unit, $5::numeric, $6, $9::jsonb, $10, period.p
  FROM period
RETURNING ${COLUMNS}, (SELECT count(*) FROM closed)::int AS superseded`;

export async function assertFact(
  client: PoolClient,
  fact: NewFact,
): Promise<{ fact: FactVersion; superseded: number }> {
  await client.query("SET CONSTRAINTS facts_no_overlap DEFERRED");
  const result = await client.query<FactRow & { superseded: number }>(ASSERT_FACT_SQL, [
    fact.key,
    fact.label,
    fact.kind,
    fact.unit,
    typeof fact.value === "number" ? fact.value : null,
    typeof fact.value === "string" ? fact.value : null,
    fact.validFrom,
    fact.validTo ?? null,
    JSON.stringify(fact.appliesTo ?? {}),
    fact.sourceUrl ?? null,
  ]);
  const row = result.rows[0];
  if (row === undefined) throw new Error("insert returned no row");
  await client.query("SET CONSTRAINTS facts_no_overlap IMMEDIATE");
  return { fact: toFact(row), superseded: row.superseded };
}

/** FactSource backed by Postgres, scoped to one tenant per call. */
export class PgFactSource implements FactSource {
  constructor(
    private readonly pool: Pool,
    private readonly tenantId: string,
  ) {}

  snapshot(keys: string[], validAt: Date, knownAt: Date): Promise<FactSnapshot> {
    return withTenant(this.pool, this.tenantId, (client) =>
      snapshotFacts(client, keys, validAt, knownAt),
    );
  }
}
