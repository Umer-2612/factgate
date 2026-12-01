import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { listDecisions, shownOn, verifyChain } from "../audit/pg-audit.js";
import { sha256 } from "../db/seed.js";
import { withTenant } from "../db/tenant.js";
import { assertFact, factHistory, factsAsOf } from "../facts/pg-facts.js";
import { FACT_KINDS, FACT_UNITS } from "../facts/types.js";
import { runGate } from "../gate/service.js";
import { parseJourney } from "../journey/schema.js";
import { HttpError, errorHandler } from "./errors.js";

export interface AppOptions {
  pool: Pool;
  logger?: boolean;
  rateLimitPerMinute?: number;
}

declare module "fastify" {
  interface FastifyRequest {
    tenantId: string;
  }
}

const MAX_BODY_BYTES = 1_048_576;
const DEFAULT_RATE_LIMIT = 120;

const isoInstant = z.iso.datetime({ offset: true });
const FACT_KEY = z
  .string()
  .regex(/^[a-z0-9]+(\.[a-z0-9_-]+)+$/)
  .max(120);

const GateBody = z.object({ journey: z.unknown(), knownAt: isoInstant.optional() }).strict();

const FactQuery = z
  .object({
    keys: z
      .string()
      .min(1)
      .transform((s) => s.split(","))
      .pipe(z.array(FACT_KEY).min(1).max(50)),
    validAt: isoInstant.optional(),
    knownAt: isoInstant.optional(),
  })
  .strict();

const NewFactBody = z
  .object({
    key: FACT_KEY.refine(
      (k) => !k.startsWith("cbi.") && !k.startsWith("cpc."),
      "cbi.* and cpc.* keys are reserved for regulatory data",
    ),
    label: z.string().min(1).max(300),
    kind: z.enum(FACT_KINDS),
    unit: z.enum(FACT_UNITS),
    value: z.union([z.number(), z.string().min(1).max(5000)]),
    appliesTo: z
      .record(z.enum(["product", "rateType", "borrowerType"]), z.string().max(50))
      .optional(),
    sourceUrl: z
      .url({ protocol: /^https$/ })
      .max(2000)
      .optional(),
    validFrom: isoInstant,
    validTo: isoInstant.nullable().optional(),
  })
  .strict()
  .refine((f) => (f.unit === "text") === (typeof f.value === "string"), {
    error: "text facts need a string value; other units need a number",
    path: ["value"],
  })
  .refine((f) => (f.kind === "disclosure") === (f.unit === "text"), {
    error: "disclosures, and only disclosures, use the text unit",
    path: ["unit"],
  })
  .refine((f) => f.validTo == null || new Date(f.validTo) > new Date(f.validFrom), {
    error: "validTo must be after validFrom",
    path: ["validTo"],
  });

const JourneyParams = z.object({ journeyId: z.string().min(1).max(100) }).strict();
const ShownQuery = z.object({ on: isoInstant }).strict();
const DecisionsQuery = z
  .object({ limit: z.coerce.number().int().min(1).max(200).default(50) })
  .strict();
const KeyParams = z.object({ key: FACT_KEY }).strict();

async function authenticate(pool: Pool, request: FastifyRequest): Promise<string> {
  const header = request.headers.authorization;
  const match = header === undefined ? null : /^Bearer ([A-Za-z0-9._~+/=-]{8,200})$/.exec(header);
  if (match?.[1] === undefined)
    throw new HttpError(401, "unauthorised", "Send an API key as 'Authorization: Bearer <key>'.");
  const result = await pool.query<{ tenant: string | null }>(
    "SELECT tenant_for_api_key($1)::text AS tenant",
    [sha256(match[1])],
  );
  const tenant = result.rows[0]?.tenant ?? null;
  if (tenant === null) throw new HttpError(401, "unauthorised", "Unknown API key.");
  return tenant;
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const { pool } = options;
  const app = Fastify({ logger: options.logger ?? false, bodyLimit: MAX_BODY_BYTES });
  app.setErrorHandler(errorHandler);
  app.decorateRequest("tenantId", "");

  await app.register(rateLimit, {
    max: options.rateLimitPerMinute ?? DEFAULT_RATE_LIMIT,
    timeWindow: "1 minute",
    keyGenerator: (request) => request.headers.authorization ?? request.ip,
  });

  app.get("/healthz", async () => {
    await pool.query("SELECT 1");
    return { data: { status: "ok" } };
  });

  await app.register(
    (api, _opts, done) => {
      api.addHook("onRequest", async (request) => {
        request.tenantId = await authenticate(pool, request);
      });

      api.post("/gate", async (request) => {
        const body = GateBody.parse(request.body);
        const parsed = parseJourney(body.journey);
        if (!parsed.ok)
          throw new HttpError(
            400,
            "invalid_journey",
            "The journey does not match the schema.",
            parsed.issues,
          );
        const knownAt = body.knownAt === undefined ? new Date() : new Date(body.knownAt);
        return { data: await runGate(pool, request.tenantId, parsed.journey, knownAt) };
      });

      api.get("/facts", async (request) => {
        const query = FactQuery.parse(request.query);
        const now = new Date();
        const validAt = query.validAt === undefined ? now : new Date(query.validAt);
        const knownAt = query.knownAt === undefined ? now : new Date(query.knownAt);
        const facts = await withTenant(pool, request.tenantId, (c) =>
          factsAsOf(c, query.keys, validAt, knownAt),
        );
        return { data: facts.filter((f) => query.keys.includes(f.key)) };
      });

      api.get("/facts/:key/history", async (request) => {
        const { key } = KeyParams.parse(request.params);
        return { data: await withTenant(pool, request.tenantId, (c) => factHistory(c, key)) };
      });

      api.post("/facts", async (request, reply) => {
        const body = NewFactBody.parse(request.body);
        const result = await withTenant(pool, request.tenantId, (c) =>
          assertFact(c, {
            ...body,
            validFrom: new Date(body.validFrom),
            validTo: body.validTo == null ? null : new Date(body.validTo),
          }),
        );
        return reply.status(201).send({ data: result });
      });

      api.get("/audit/journeys/:journeyId/shown", async (request) => {
        const { journeyId } = JourneyParams.parse(request.params);
        const { on } = ShownQuery.parse(request.query);
        const shown = await withTenant(pool, request.tenantId, (c) =>
          shownOn(c, journeyId, new Date(on)),
        );
        if (shown === null)
          throw new HttpError(
            404,
            "not_found",
            `No approved version of ${journeyId} was live on ${on}.`,
          );
        return { data: shown };
      });

      api.get("/audit/journeys/:journeyId/decisions", async (request) => {
        const { journeyId } = JourneyParams.parse(request.params);
        const { limit } = DecisionsQuery.parse(request.query);
        return {
          data: await withTenant(pool, request.tenantId, (c) => listDecisions(c, journeyId, limit)),
        };
      });

      api.get("/audit/verify", async (request) => {
        const firstBadId = await withTenant(pool, request.tenantId, verifyChain);
        return { data: { intact: firstBadId === null, firstBadId } };
      });

      done();
    },
    { prefix: "/v1" },
  );

  return app;
}
