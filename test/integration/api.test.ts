import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../../src/api/app.js";
import { DEMO_IE_TENANT_ID, DEMO_OTHER_TENANT_ID } from "../../src/facts/demo-facts.js";
import { ftbFixedJourney, ftbFixedJourney2027 } from "../fixtures/journeys.js";
import { API_KEYS, createTestDatabase, hasDatabase, type TestDatabase } from "./db.js";

const IE = { authorization: `Bearer ${API_KEYS[DEMO_IE_TENANT_ID]}` };
const OTHER = { authorization: `Bearer ${API_KEYS[DEMO_OTHER_TENANT_ID]}` };

describe.skipIf(!hasDatabase)("HTTP API", () => {
  let db: TestDatabase;
  let app: FastifyInstance;

  beforeAll(async () => {
    db = await createTestDatabase("factgate_test_api");
    app = await buildApp({ pool: db.appPool, rateLimitPerMinute: 1000 });
  });
  afterAll(async () => {
    await app.close();
    await db.close();
  });

  it("reports health without auth", async () => {
    const res = await app.inject({ method: "GET", url: "/healthz" });
    expect(res.json()).toEqual({ data: { status: "ok" } });
  });

  it("rejects missing and unknown API keys", async () => {
    expect((await app.inject({ method: "GET", url: "/v1/audit/verify" })).statusCode).toBe(401);
    const res = await app.inject({
      method: "GET",
      url: "/v1/audit/verify",
      headers: { authorization: "Bearer not-a-real-key" },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: { code: "unauthorised", message: "Unknown API key." } });
  });

  it("gates a journey and returns the decision with an audit id", async () => {
    const journey = ftbFixedJourney2027();
    const res = await app.inject({
      method: "POST",
      url: "/v1/gate",
      headers: IE,
      payload: { journey },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ data: { decision: string; auditId: string; findings: unknown[] } }>();
    expect(body.data.decision).toBe("pass");
    expect(body.data.auditId).toMatch(/^\d+$/);
  });

  it("returns findings for a blocked journey", async () => {
    const journey = {
      ...ftbFixedJourney2027([
        {
          type: "text",
          id: "bad",
          text: "Borrow up to 4.5x your income.",
          factRefs: ["cbi.mortgage.lti.ftb"],
        },
      ]),
      version: 2,
    };
    const res = await app.inject({
      method: "POST",
      url: "/v1/gate",
      headers: IE,
      payload: { journey },
    });
    const body = res.json<{ data: { decision: string; findings: { ruleId: string }[] } }>();
    expect(body.data.decision).toBe("block");
    expect(body.data.findings.map((f) => f.ruleId)).toEqual(["FG004"]);
  });

  it("rejects an invalid journey with the paths that failed", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/gate",
      headers: IE,
      payload: { journey: { id: "x" } },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("invalid_journey");
  });

  it("rejects unknown top-level fields", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/gate",
      headers: IE,
      payload: { journey: ftbFixedJourney(), extra: 1 },
    });
    expect(res.statusCode).toBe(400);
  });

  it("returns 409 when a stored version is resubmitted with new content", async () => {
    const journey = { ...ftbFixedJourney2027(), title: "changed" };
    const res = await app.inject({
      method: "POST",
      url: "/v1/gate",
      headers: IE,
      payload: { journey },
    });
    expect(res.statusCode).toBe(409);
  });

  it("reads facts as of a date and as known at a date", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/v1/facts?keys=lender.mortgage.variable.aprc&validAt=2026-06-01T00:00:00Z&knownAt=2026-01-20T00:00:00Z",
      headers: IE,
    });
    expect(res.json<{ data: { valueNum: number }[] }>().data.map((f) => f.valueNum)).toEqual([4.4]);
  });

  it("asserts a new fact and supersedes the old one", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/facts",
      headers: IE,
      payload: {
        key: "lender.mortgage.fixed3.rate",
        label: "3-year fixed mortgage interest rate (example)",
        kind: "rate",
        unit: "percent",
        value: 3.7,
        validFrom: "2027-02-01T00:00:00Z",
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json<{ data: { superseded: number } }>().data.superseded).toBe(1);
    const history = await app.inject({
      method: "GET",
      url: "/v1/facts/lender.mortgage.fixed3.rate/history",
      headers: IE,
    });
    expect(history.json<{ data: unknown[] }>().data).toHaveLength(3);
  });

  it("refuses to let a lender write regulatory keys", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/facts",
      headers: IE,
      payload: {
        key: "cbi.mortgage.lti.ftb",
        label: "x",
        kind: "cap",
        unit: "multiple",
        value: 9,
        validFrom: "2027-01-01T00:00:00Z",
      },
    });
    expect(res.statusCode).toBe(400);
  });

  it("validates fact bodies", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/facts",
      headers: IE,
      payload: {
        key: "lender.x.y",
        label: "x",
        kind: "rate",
        unit: "percent",
        value: "three",
        validFrom: "2027-01-01T00:00:00Z",
        validTo: "2026-01-01T00:00:00Z",
      },
    });
    expect(res.statusCode).toBe(400);
    expect(
      res.json<{ error: { details: { path: string }[] } }>().error.details.map((d) => d.path),
    ).toEqual(["value", "validTo"]);
  });

  it("answers what was shown on a date, and 404s before it went live", async () => {
    const shown = await app.inject({
      method: "GET",
      url: "/v1/audit/journeys/ftb-fixed-affordability/shown?on=2027-02-01T00:00:00Z",
      headers: IE,
    });
    expect(shown.json<{ data: { journeyVersion: number } }>().data.journeyVersion).toBe(1);
    const early = await app.inject({
      method: "GET",
      url: "/v1/audit/journeys/ftb-fixed-affordability/shown?on=2026-01-01T00:00:00Z",
      headers: IE,
    });
    expect(early.statusCode).toBe(404);
  });

  it("keeps each tenant's audit trail private", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/v1/audit/journeys/ftb-fixed-affordability/decisions",
      headers: OTHER,
    });
    expect(res.json()).toEqual({ data: [] });
    const mine = await app.inject({
      method: "GET",
      url: "/v1/audit/journeys/ftb-fixed-affordability/decisions?limit=5",
      headers: IE,
    });
    expect(mine.json<{ data: unknown[] }>().data).toHaveLength(2);
  });

  it("verifies the audit chain", async () => {
    const res = await app.inject({ method: "GET", url: "/v1/audit/verify", headers: IE });
    expect(res.json()).toEqual({ data: { intact: true, firstBadId: null } });
  });

  it("rate limits per API key", async () => {
    const limited = await buildApp({ pool: db.appPool, rateLimitPerMinute: 2 });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 3; i += 1)
        codes.push(
          (await limited.inject({ method: "GET", url: "/v1/audit/verify", headers: OTHER }))
            .statusCode,
        );
      expect(codes).toEqual([200, 200, 429]);
    } finally {
      await limited.close();
    }
  });
});
