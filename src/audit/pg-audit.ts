import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import type { Journey } from "../journey/schema.js";
import type { GateReport } from "../rules/types.js";

export class JourneyConflictError extends Error {}

/** Stable JSON so the same journey always hashes the same. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Store a journey version. Re-submitting identical content is fine; changing a stored version is not. */
export async function saveJourney(client: PoolClient, journey: Journey): Promise<void> {
  const body = canonicalJson(journey);
  const digest = createHash("sha256").update(body, "utf8").digest();
  const inserted = await client.query(
    `INSERT INTO journeys (journey_id, version, doc, doc_sha256) VALUES ($1, $2, $3::jsonb, $4)
     ON CONFLICT (tenant_id, journey_id, version) DO NOTHING`,
    [journey.id, journey.version, body, digest],
  );
  if (inserted.rowCount === 1) return;
  const existing = await client.query<{ same: boolean }>(
    "SELECT doc_sha256 = $3 AS same FROM journeys WHERE journey_id = $1 AND version = $2",
    [journey.id, journey.version, digest],
  );
  if (existing.rows[0]?.same !== true) {
    throw new JourneyConflictError(
      `journey ${journey.id} version ${journey.version} already exists with different content; bump the version`,
    );
  }
}

export interface DecisionRecord {
  id: string;
  decidedAt: Date;
  rowHash: string;
}

export async function recordDecision(
  client: PoolClient,
  journey: Journey,
  report: GateReport,
  knownAt: Date,
): Promise<DecisionRecord> {
  const result = await client.query<{ id: string; decided_at: Date; row_hash: string }>(
    `INSERT INTO gate_decisions (journey_id, journey_version, decision, publish_at, known_at, findings, fact_ids)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::bigint[])
     RETURNING id::text, decided_at, encode(row_hash, 'hex') AS row_hash`,
    [
      journey.id,
      journey.version,
      report.decision,
      journey.publishAt,
      knownAt,
      JSON.stringify(report.findings),
      report.factVersionIds,
    ],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error("audit insert returned no row");
  return { id: row.id, decidedAt: row.decided_at, rowHash: row.row_hash };
}

/**
 * What customers saw in journey J on date D, and which facts backed it.
 *
 * The live version is the latest passing decision that had both been made and
 * reached its publish date by D. For each fact version that decision relied on,
 * the query also says whether that version was still in force on D, and what
 * the fact said on D as we know it now, so a reviewer can spot drift.
 */
export const SHOWN_ON_SQL = `
WITH live AS (
  SELECT d.*
    FROM gate_decisions d
   WHERE d.journey_id = $1
     AND d.decision = 'pass'
     AND greatest(d.publish_at, d.decided_at) <= $2::timestamptz
   ORDER BY greatest(d.publish_at, d.decided_at) DESC, d.id DESC
   LIMIT 1
)
SELECT live.id::text AS decision_id,
       live.journey_version,
       live.publish_at,
       live.decided_at,
       encode(live.row_hash, 'hex') AS row_hash,
       j.doc,
       f.id::text AS fact_id,
       f.fact_key,
       f.label,
       coalesce(f.value_num::text, f.value_text) AS value_used,
       lower(f.valid) AS valid_from,
       upper(f.valid) AS valid_to,
       f.valid @> $2::timestamptz AS still_in_force_on_date,
       coalesce(on_date.value_num::text, on_date.value_text) AS value_on_date
  FROM live
  JOIN journeys j
    ON j.tenant_id = live.tenant_id AND j.journey_id = live.journey_id AND j.version = live.journey_version
  LEFT JOIN LATERAL unnest(live.fact_ids) AS used(fact_id) ON true
  LEFT JOIN facts f ON f.id = used.fact_id
  LEFT JOIN LATERAL (
    SELECT c.value_num, c.value_text
      FROM facts c
     WHERE c.tenant_id = f.tenant_id
       AND c.fact_key = f.fact_key
       AND c.valid @> $2::timestamptz
       AND c.recorded @> now()
  ) AS on_date ON true
 ORDER BY f.fact_key`;

export interface ShownFact {
  factId: string;
  key: string;
  label: string;
  valueUsed: string;
  validFrom: Date;
  validTo: Date | null;
  stillInForceOnDate: boolean;
  valueOnDate: string | null;
}

export interface ShownOnDate {
  decisionId: string;
  journeyVersion: number;
  publishAt: Date;
  decidedAt: Date;
  rowHash: string;
  journey: unknown;
  facts: ShownFact[];
}

interface ShownRow {
  decision_id: string;
  journey_version: number;
  publish_at: Date;
  decided_at: Date;
  row_hash: string;
  doc: unknown;
  fact_id: string | null;
  fact_key: string | null;
  label: string | null;
  value_used: string | null;
  valid_from: Date | null;
  valid_to: Date | null;
  still_in_force_on_date: boolean | null;
  value_on_date: string | null;
}

export async function shownOn(
  client: PoolClient,
  journeyId: string,
  date: Date,
): Promise<ShownOnDate | null> {
  const rows = (await client.query<ShownRow>(SHOWN_ON_SQL, [journeyId, date])).rows;
  const first = rows[0];
  if (first === undefined) return null;
  return {
    decisionId: first.decision_id,
    journeyVersion: first.journey_version,
    publishAt: first.publish_at,
    decidedAt: first.decided_at,
    rowHash: first.row_hash,
    journey: first.doc,
    facts: rows
      .filter((r) => r.fact_id !== null)
      .map((r) => ({
        factId: r.fact_id ?? "",
        key: r.fact_key ?? "",
        label: r.label ?? "",
        valueUsed: r.value_used ?? "",
        validFrom: r.valid_from ?? new Date(0),
        validTo: r.valid_to,
        stillInForceOnDate: r.still_in_force_on_date === true,
        valueOnDate: r.value_on_date,
      })),
  };
}

/** Recompute the hash chain. Returns the id of the first bad row, or null if intact. */
export const VERIFY_CHAIN_SQL = `
SELECT id::text
  FROM (
    SELECT d.id,
           d.seq,
           d.prev_hash,
           d.row_hash,
           lag(d.row_hash) OVER (PARTITION BY d.tenant_id ORDER BY d.seq) AS expected_prev,
           lag(d.seq, 1, 0::bigint) OVER (PARTITION BY d.tenant_id ORDER BY d.seq) AS expected_seq,
           gate_decision_hash(d.prev_hash, d.seq, d.tenant_id, d.journey_id, d.journey_version, d.decision,
                              d.publish_at, d.known_at, d.decided_at, d.findings, d.fact_ids) AS recomputed
      FROM gate_decisions d
  ) chain
 WHERE prev_hash IS DISTINCT FROM expected_prev
    OR seq <> expected_seq + 1
    OR row_hash <> recomputed
 ORDER BY seq
 LIMIT 1`;

export async function verifyChain(client: PoolClient): Promise<string | null> {
  const result = await client.query<{ id: string }>(VERIFY_CHAIN_SQL);
  return result.rows[0]?.id ?? null;
}

export interface DecisionSummary {
  id: string;
  journeyId: string;
  journeyVersion: number;
  decision: "pass" | "block";
  publishAt: Date;
  decidedAt: Date;
  findingCount: number;
}

export async function listDecisions(
  client: PoolClient,
  journeyId: string,
  limit: number,
): Promise<DecisionSummary[]> {
  const result = await client.query<{
    id: string;
    journey_id: string;
    journey_version: number;
    decision: "pass" | "block";
    publish_at: Date;
    decided_at: Date;
    finding_count: number;
  }>(
    `SELECT id::text, journey_id, journey_version, decision, publish_at, decided_at,
            jsonb_array_length(findings) AS finding_count
       FROM gate_decisions
      WHERE journey_id = $1
      ORDER BY id DESC
      LIMIT $2`,
    [journeyId, limit],
  );
  return result.rows.map((r) => ({
    id: r.id,
    journeyId: r.journey_id,
    journeyVersion: r.journey_version,
    decision: r.decision,
    publishAt: r.publish_at,
    decidedAt: r.decided_at,
    findingCount: r.finding_count,
  }));
}
