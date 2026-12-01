import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listDecisions, shownOn, verifyChain } from "../../src/audit/pg-audit.js";
import { withTenant } from "../../src/db/tenant.js";
import { DEMO_IE_TENANT_ID } from "../../src/facts/demo-facts.js";
import { runGate } from "../../src/gate/service.js";
import type { Journey } from "../../src/journey/schema.js";
import { ftbFixedJourney } from "../fixtures/journeys.js";
import { createTestDatabase, hasDatabase, type TestDatabase } from "./db.js";

const IE = DEMO_IE_TENANT_ID;

function version(n: number, publishAt: string, aprc: number): Journey {
  const base = ftbFixedJourney();
  return {
    ...base,
    version: n,
    publishAt,
    screens: base.screens.map((s) => ({
      ...s,
      blocks: s.blocks.map((b) =>
        b.id === "aprc" && b.type === "number" ? { ...b, value: aprc } : b,
      ),
    })),
  };
}

describe.skipIf(!hasDatabase)("audit log", () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await createTestDatabase("factgate_test_audit");
    // v1 passes, v2 is blocked (wrong rate), v3 passes with a later publish date.
    await runGate(db.appPool, IE, version(1, "2027-01-10T09:00:00Z", 3.85));
    await runGate(db.appPool, IE, version(2, "2027-02-01T09:00:00Z", 3.99));
    await runGate(db.appPool, IE, version(3, "2027-03-01T09:00:00Z", 3.85));
  });
  afterAll(async () => db.close());

  it("records every decision, blocked ones included", async () => {
    const decisions = await withTenant(db.appPool, IE, (c) =>
      listDecisions(c, "ftb-fixed-affordability", 10),
    );
    expect(decisions.map((x) => [x.journeyVersion, x.decision])).toEqual([
      [3, "pass"],
      [2, "block"],
      [1, "pass"],
    ]);
  });

  it("answers what customers saw on a date and which facts backed it", async () => {
    const shown = await withTenant(db.appPool, IE, (c) =>
      shownOn(c, "ftb-fixed-affordability", new Date("2027-02-15T00:00:00Z")),
    );
    expect(shown?.journeyVersion).toBe(1);
    const aprc = shown?.facts.find((f) => f.key === "lender.mortgage.fixed3.aprc");
    expect(aprc).toMatchObject({
      valueUsed: "3.85",
      stillInForceOnDate: true,
      valueOnDate: "3.85",
    });
    expect(shown?.facts.map((f) => f.key)).toContain("cpc.mortgage.warning.repayments");

    const later = await withTenant(db.appPool, IE, (c) =>
      shownOn(c, "ftb-fixed-affordability", new Date("2027-03-02T00:00:00Z")),
    );
    expect(later?.journeyVersion).toBe(3);
    const before = await withTenant(db.appPool, IE, (c) =>
      shownOn(c, "ftb-fixed-affordability", new Date("2027-01-01T00:00:00Z")),
    );
    expect(before).toBeNull();
  });

  it("links each decision to the previous one by hash", async () => {
    expect(await withTenant(db.appPool, IE, verifyChain)).toBeNull();
  });

  it("keeps the chain intact under concurrent gate runs", async () => {
    await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        runGate(db.appPool, IE, version(10 + i, "2027-04-01T09:00:00Z", 3.85)),
      ),
    );
    expect(await withTenant(db.appPool, IE, verifyChain)).toBeNull();
  });

  it("refuses to store different content under an existing version", async () => {
    await expect(runGate(db.appPool, IE, version(1, "2027-01-10T09:00:00Z", 3.9))).rejects.toThrow(
      /already exists/,
    );
  });

  it("gives the app role no way to change or delete decisions", async () => {
    const update = withTenant(db.appPool, IE, (c) =>
      c.query("UPDATE gate_decisions SET decision = 'pass'"),
    );
    await expect(update).rejects.toThrow(/permission denied/);
    const remove = withTenant(db.appPool, IE, (c) => c.query("DELETE FROM gate_decisions"));
    await expect(remove).rejects.toThrow(/permission denied/);
  });

  it("blocks UPDATE, DELETE and TRUNCATE by trigger even for the owner", async () => {
    const owner = new pg.Client({ connectionString: db.adminUrl });
    await owner.connect();
    try {
      await owner.query("SET ROLE factgate_owner; SET search_path = factgate, public");
      await owner.query("SELECT set_config('factgate.tenant_id', $1, false)", [IE]);
      await expect(owner.query("UPDATE gate_decisions SET decision = 'pass'")).rejects.toThrow(
        /append-only/,
      );
      await expect(owner.query("DELETE FROM gate_decisions")).rejects.toThrow(/append-only/);
      await expect(owner.query("TRUNCATE gate_decisions CASCADE")).rejects.toThrow(/append-only/);
    } finally {
      await owner.end();
    }
  });

  it("detects a superuser edit that bypasses the triggers", async () => {
    const admin = new pg.Client({ connectionString: db.adminUrl });
    await admin.connect();
    try {
      await admin.query("SET search_path = factgate, public");
      await admin.query("SET session_replication_role = replica");
      const target = await admin.query<{ id: string }>(
        "SELECT id::text FROM gate_decisions WHERE decision = 'block' LIMIT 1",
      );
      await admin.query("UPDATE gate_decisions SET decision = 'pass' WHERE id = $1", [
        target.rows[0]?.id,
      ]);
      expect(await withTenant(db.appPool, IE, verifyChain)).toBe(target.rows[0]?.id);
    } finally {
      await admin.end();
    }
  });
});
