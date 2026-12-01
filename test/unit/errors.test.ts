import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { HttpError, errorHandler } from "../../src/api/errors.js";
import { JourneyConflictError } from "../../src/audit/pg-audit.js";
import { TenantError } from "../../src/db/tenant.js";

async function statusFor(error: unknown): Promise<{ status: number; code: string }> {
  const app = Fastify();
  app.setErrorHandler(errorHandler);
  app.get("/", () => {
    throw error;
  });
  const res = await app.inject({ method: "GET", url: "/" });
  await app.close();
  return { status: res.statusCode, code: res.json<{ error: { code: string } }>().error.code };
}

describe("errorHandler", () => {
  it("maps known errors to stable codes", async () => {
    expect(await statusFor(new HttpError(404, "not_found", "x"))).toEqual({
      status: 404,
      code: "not_found",
    });
    expect(await statusFor(z.object({ a: z.string() }).safeParse({}).error)).toEqual({
      status: 400,
      code: "invalid_request",
    });
    expect(await statusFor(new JourneyConflictError("x"))).toEqual({
      status: 409,
      code: "journey_version_conflict",
    });
    expect(await statusFor(new TenantError("x"))).toEqual({ status: 401, code: "unauthorised" });
    expect(await statusFor(Object.assign(new Error("overlap"), { code: "23P01" }))).toEqual({
      status: 409,
      code: "fact_overlap",
    });
    expect(await statusFor(Object.assign(new Error("bad"), { code: "22007" }))).toEqual({
      status: 400,
      code: "invalid_data",
    });
  });

  it("hides internal errors behind a generic message", async () => {
    const app = Fastify({ logger: false });
    app.setErrorHandler(errorHandler);
    app.get("/", () => {
      throw new Error("connection string with password");
    });
    const res = await app.inject({ method: "GET", url: "/" });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain("password");
    await app.close();
  });
});
