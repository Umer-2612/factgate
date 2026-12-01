import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "../../src/db/tenant.js";
import { DEMO_IE_TENANT_ID } from "../../src/facts/demo-facts.js";
import { assertFact, factHistory, factsAsOf } from "../../src/facts/pg-facts.js";
import { createTestDatabase, hasDatabase, type TestDatabase } from "./db.js";

const IE = DEMO_IE_TENANT_ID;
const d = (iso: string) => new Date(iso);

describe.skipIf(!hasDatabase)("bitemporal facts", () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await createTestDatabase("factgate_test_facts");
  });
  afterAll(async () => db.close());

  const valueAt = (key: string, validAt: string, knownAt: string) =>
    withTenant(
      db.appPool,
      IE,
      async (c) =>
        (await factsAsOf(c, [key], d(validAt), d(knownAt))).find((f) => f.key === key)?.valueNum ??
        null,
    );

  it("answers what was true on a date (valid time)", async () => {
    expect(
      await valueAt("cbi.mortgage.lti.ftb", "2022-06-01T00:00:00Z", "2026-12-01T00:00:00Z"),
    ).toBe(3.5);
    expect(
      await valueAt("cbi.mortgage.lti.ftb", "2024-06-01T00:00:00Z", "2026-12-01T00:00:00Z"),
    ).toBe(4);
  });

  it("answers what we believed at the time (recorded time)", async () => {
    expect(
      await valueAt(
        "lender.mortgage.variable.aprc",
        "2026-06-01T00:00:00Z",
        "2026-01-20T00:00:00Z",
      ),
    ).toBe(4.4);
    expect(
      await valueAt(
        "lender.mortgage.variable.aprc",
        "2026-06-01T00:00:00Z",
        "2026-12-01T00:00:00Z",
      ),
    ).toBe(4.45);
  });

  it("knew nothing about the 4x limit before the framework was published", async () => {
    expect(
      await valueAt("cbi.mortgage.lti.ftb", "2024-06-01T00:00:00Z", "2022-01-01T00:00:00Z"),
    ).toBeNull();
  });

  it("rejects two current values for the same fact and period (exclusion constraint)", async () => {
    const attempt = withTenant(db.appPool, IE, (c) =>
      c.query(
        `INSERT INTO facts (fact_key, label, kind, unit, value_num, valid)
         VALUES ('lender.mortgage.max-term', 'x', 'cap', 'years', 40, tstzrange('2026-06-01', '2026-07-01'))`,
      ),
    );
    await expect(attempt).rejects.toMatchObject({ code: "23P01" });
  });

  it("supersedes part of a period and keeps the old belief queryable", async () => {
    const before = new Date();
    const result = await withTenant(db.appPool, IE, (c) =>
      assertFact(c, {
        key: "lender.mortgage.max-term",
        label: "Maximum mortgage term (example)",
        kind: "cap",
        unit: "years",
        value: 30,
        validFrom: d("2027-07-01T00:00:00Z"),
        validTo: d("2027-08-01T00:00:00Z"),
      }),
    );
    expect(result.superseded).toBe(1);
    const now = new Date(Date.now() + 1000).toISOString();
    expect(await valueAt("lender.mortgage.max-term", "2027-07-15T00:00:00Z", now)).toBe(30);
    expect(await valueAt("lender.mortgage.max-term", "2027-06-15T00:00:00Z", now)).toBe(35);
    expect(await valueAt("lender.mortgage.max-term", "2027-09-15T00:00:00Z", now)).toBe(35);
    expect(
      await valueAt("lender.mortgage.max-term", "2027-07-15T00:00:00Z", before.toISOString()),
    ).toBe(35);

    const history = await withTenant(db.appPool, IE, (c) =>
      factHistory(c, "lender.mortgage.max-term"),
    );
    expect(history.map((f) => [f.valueNum, f.recordedTo === null])).toEqual([
      [35, false],
      [35, true],
      [30, true],
      [35, true],
    ]);
  });

  it("does not allow history to be edited or deleted", async () => {
    const edit = withTenant(db.appPool, IE, (c) =>
      c.query("UPDATE facts SET value_num = 1 WHERE fact_key = 'lender.mortgage.max-term'"),
    );
    await expect(edit).rejects.toThrow(/permission denied/);
    const reopen = withTenant(db.appPool, IE, (c) =>
      c.query(
        "UPDATE facts SET recorded = tstzrange(lower(recorded), NULL) WHERE fact_key = 'lender.mortgage.max-term' AND NOT upper_inf(recorded)",
      ),
    );
    await expect(reopen).rejects.toThrow(/already superseded/);
    const remove = withTenant(db.appPool, IE, (c) =>
      c.query("DELETE FROM facts WHERE fact_key = 'lender.mortgage.max-term'"),
    );
    await expect(remove).rejects.toThrow(/permission denied/);
  });
});
