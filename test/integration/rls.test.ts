import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "../../src/db/tenant.js";
import {
  DEMO_IE_TENANT_ID,
  DEMO_OTHER_TENANT_ID,
  REGULATOR_TENANT_ID,
} from "../../src/facts/demo-facts.js";
import { runGate } from "../../src/gate/service.js";
import { ftbFixedJourney } from "../fixtures/journeys.js";
import { createTestDatabase, hasDatabase, type TestDatabase } from "./db.js";

const IE = DEMO_IE_TENANT_ID;
const OTHER = DEMO_OTHER_TENANT_ID;

describe.skipIf(!hasDatabase)("row-level security", () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await createTestDatabase("factgate_test_rls");
    await runGate(db.appPool, IE, { ...ftbFixedJourney(), publishAt: "2027-01-10T09:00:00Z" });
  });
  afterAll(async () => db.close());

  const count = (tenant: string, sql: string, params: unknown[] = []) =>
    withTenant(db.appPool, tenant, async (c) =>
      Number(
        (await c.query<{ n: string }>(`SELECT count(*) AS n FROM (${sql}) q`, params)).rows[0]?.n,
      ),
    );

  it("lets a tenant read its own facts and the shared regulatory facts", async () => {
    expect(await count(IE, "SELECT 1 FROM facts WHERE tenant_id = $1", [IE])).toBeGreaterThan(0);
    expect(
      await count(IE, "SELECT 1 FROM facts WHERE tenant_id = $1", [REGULATOR_TENANT_ID]),
    ).toBeGreaterThan(0);
  });

  it("returns nothing when one tenant reads another tenant's facts, journeys or decisions", async () => {
    expect(await count(OTHER, "SELECT 1 FROM facts WHERE tenant_id = $1", [IE])).toBe(0);
    expect(
      await count(OTHER, "SELECT 1 FROM facts WHERE fact_key = 'lender.mortgage.variable.aprc'"),
    ).toBe(0);
    expect(await count(OTHER, "SELECT 1 FROM journeys")).toBe(0);
    expect(await count(OTHER, "SELECT 1 FROM gate_decisions")).toBe(0);
    expect(await count(IE, "SELECT 1 FROM gate_decisions")).toBe(1);
  });

  it("sees only its own tenant row", async () => {
    expect(await count(OTHER, "SELECT 1 FROM tenants")).toBe(1);
    expect(await count(OTHER, "SELECT 1 FROM tenants WHERE id = $1", [IE])).toBe(0);
  });

  it("returns no tenant rows when no tenant is set", async () => {
    const result = await db.appPool.query(
      "SELECT count(*)::int AS n FROM facts WHERE tenant_id <> $1",
      [REGULATOR_TENANT_ID],
    );
    expect(result.rows[0]).toEqual({ n: 0 });
  });

  it("does not leak the tenant setting to the next use of a pooled connection", async () => {
    await withTenant(db.appPool, IE, () => Promise.resolve(undefined));
    const clients = await Promise.all([
      db.appPool.connect(),
      db.appPool.connect(),
      db.appPool.connect(),
      db.appPool.connect(),
    ]);
    try {
      for (const client of clients) {
        const setting = await client.query<{ t: string | null }>(
          "SELECT current_setting('factgate.tenant_id', true) AS t",
        );
        expect(setting.rows[0]?.t ?? "").toBe("");
      }
    } finally {
      for (const c of clients) c.release();
    }
  });

  it("rejects a write into another tenant's facts", async () => {
    const attempt = withTenant(db.appPool, OTHER, (c) =>
      c.query(
        `INSERT INTO facts (tenant_id, fact_key, label, kind, unit, value_num, valid)
         VALUES ($1, 'lender.mortgage.fixed3.aprc', 'x', 'rate', 'percent', 0.1, tstzrange('2030-01-01', NULL))`,
        [IE],
      ),
    );
    await expect(attempt).rejects.toThrow(/row-level security/);
  });

  it("rejects a journey written into another tenant", async () => {
    const attempt = withTenant(db.appPool, OTHER, (c) =>
      c.query(
        `INSERT INTO journeys (tenant_id, journey_id, version, doc, doc_sha256) VALUES ($1, 'x', 1, '{}', sha256('x'))`,
        [IE],
      ),
    );
    await expect(attempt).rejects.toThrow(/row-level security/);
  });

  it("cannot update another tenant's facts: the rows are invisible", async () => {
    const result = await withTenant(db.appPool, OTHER, (c) =>
      c.query(
        "UPDATE facts SET recorded = tstzrange(lower(recorded), now()) WHERE tenant_id = $1",
        [IE],
      ),
    );
    expect(result.rowCount).toBe(0);
  });

  it("cannot write regulatory facts even when claiming to be the regulator", async () => {
    const attempt = withTenant(db.appPool, REGULATOR_TENANT_ID, (c) =>
      c.query(
        `INSERT INTO facts (fact_key, label, kind, unit, value_num, valid)
         VALUES ('cbi.mortgage.lti.ftb', 'x', 'cap', 'multiple', 9, tstzrange('2030-01-01', NULL))`,
      ),
    );
    await expect(attempt).rejects.toThrow(/row-level security/);
  });

  it("cannot backdate when a fact was recorded", async () => {
    const attempt = withTenant(db.appPool, IE, (c) =>
      c.query(
        `INSERT INTO facts (fact_key, label, kind, unit, value_num, valid, recorded)
         VALUES ('lender.test.x', 'x', 'rate', 'percent', 1, tstzrange('2030-01-01', NULL), tstzrange('2001-01-01', NULL))`,
      ),
    );
    await expect(attempt).rejects.toThrow(/permission denied/);
  });

  it("runs as a role that is not the owner, not a superuser and cannot bypass RLS", async () => {
    const role = await db.appPool.query(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
    );
    expect(role.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
    const owned = await db.appPool.query(
      "SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'factgate' AND tableowner = current_user",
    );
    expect(owned.rows[0]).toEqual({ n: 0 });
    await expect(db.appPool.query("ALTER TABLE facts DISABLE ROW LEVEL SECURITY")).rejects.toThrow(
      /must be owner/,
    );
  });

  it("rejects a malformed tenant id before touching the database", async () => {
    await expect(
      withTenant(db.appPool, "'; DROP TABLE facts; --", () => Promise.resolve(1)),
    ).rejects.toThrow(/UUID/);
  });

  it("forces RLS on the owner too", async () => {
    const owner = new pg.Client({ connectionString: db.adminUrl });
    await owner.connect();
    try {
      await owner.query("SET ROLE factgate_owner; SET search_path = factgate, public");
      const result = await owner.query("SELECT count(*)::int AS n FROM journeys");
      expect(result.rows[0]).toEqual({ n: 0 });
    } finally {
      await owner.end();
    }
  });
});
