import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";
import { ZodError } from "zod";
import { JourneyConflictError } from "../audit/pg-audit.js";
import { TenantError } from "../db/tenant.js";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

interface PgLikeError {
  code?: unknown;
}

function pgCode(error: unknown): string | undefined {
  const code = (error as PgLikeError).code;
  return typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
}

/** One error shape for every endpoint: { error: { code, message, details? } }. Internals never leak. */
export function errorHandler(
  error: FastifyError | Error,
  request: FastifyRequest,
  reply: FastifyReply,
): void {
  if (error instanceof HttpError) {
    void reply
      .status(error.status)
      .send({ error: { code: error.code, message: error.message, details: error.details } });
    return;
  }
  if (error instanceof ZodError) {
    const details = error.issues.map((i) => ({
      path: i.path.map(String).join("."),
      message: i.message,
    }));
    void reply.status(400).send({
      error: {
        code: "invalid_request",
        message: "The request did not pass validation.",
        details,
      },
    });
    return;
  }
  if (error instanceof JourneyConflictError) {
    void reply
      .status(409)
      .send({ error: { code: "journey_version_conflict", message: error.message } });
    return;
  }
  if (error instanceof TenantError) {
    void reply.status(401).send({ error: { code: "unauthorised", message: "Unknown tenant." } });
    return;
  }
  const code = pgCode(error);
  if (code === "23P01") {
    void reply.status(409).send({
      error: {
        code: "fact_overlap",
        message: "Another value for this fact already covers that period.",
      },
    });
    return;
  }
  if (code !== undefined && (code.startsWith("22") || code.startsWith("23"))) {
    void reply.status(400).send({
      error: { code: "invalid_data", message: "The database rejected the data as invalid." },
    });
    return;
  }
  const statusCode = (error as FastifyError).statusCode;
  if (typeof statusCode === "number" && statusCode >= 400 && statusCode < 500) {
    void reply.status(statusCode).send({ error: { code: "bad_request", message: error.message } });
    return;
  }
  request.log.error({ err: error }, "unhandled error");
  void reply.status(500).send({
    error: { code: "internal", message: "Something went wrong. The error has been logged." },
  });
}
