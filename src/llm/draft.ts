/**
 * Optional: ask Claude to draft a journey from a short brief. The draft is then
 * gated like any other journey; the model is never trusted to check itself.
 * Nothing else in factgate imports this file, so the project builds, tests and
 * runs without an API key.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import type { FactVersion } from "../facts/types.js";
import { parseJourney, type Journey } from "../journey/schema.js";

export const DRAFT_MODEL = "claude-sonnet-5-5";
const MAX_TOKENS = 16_000;

// Structured outputs need a finite schema, so branches here hold leaf blocks
// only (one level deep). The full recursive schema validates the result after.
const Leaf = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("text"),
    id: z.string(),
    text: z.string(),
    factRefs: z.array(z.string()),
  }),
  z.object({ type: z.literal("disclosure"), id: z.string(), text: z.string() }),
  z.object({
    type: z.literal("number"),
    id: z.string(),
    label: z.string(),
    value: z.number(),
    unit: z.enum(["percent", "multiple", "eur", "years"]),
    factRef: z.string().nullable(),
    computedFrom: z.array(z.string()).nullable(),
    claim: z.enum(["equals", "max", "min"]),
  }),
]);
const Branch = z.object({
  type: z.literal("branch"),
  id: z.string(),
  when: z.object({
    field: z.string(),
    op: z.enum(["eq", "neq", "gt", "gte", "lt", "lte"]),
    value: z.union([z.string(), z.number(), z.boolean()]),
  }),
  then: z.array(Leaf),
  otherwise: z.array(Leaf),
});
const DraftSchema = z.object({
  title: z.string(),
  screens: z.array(
    z.object({ id: z.string(), title: z.string(), blocks: z.array(z.union([Leaf, Branch])) }),
  ),
});
type Draft = z.infer<typeof DraftSchema>;

export interface Brief {
  id: string;
  product: "mortgage" | "savings";
  borrowerType?: "ftb" | "ssb" | "btl";
  rateType?: "fixed" | "variable";
  publishAt: string;
  brief: string;
}

interface Tokens {
  inputTokens: number;
  outputTokens: number;
}

export type DraftOutcome =
  | ({ kind: "journey"; journey: Journey } & Tokens)
  | ({ kind: "invalid"; issues: { path: string; message: string }[] } & Tokens)
  | ({ kind: "refused" | "truncated" | "unparsed"; detail: string } & Tokens);

const SYSTEM = `You draft customer-facing journeys for a lender's no-code journey builder.
Return only the journey structure requested. Rules for the content:
- Every number a customer sees must come from the fact catalogue provided, cite its key in factRef (number blocks) or factRefs (text blocks), and use the catalogue value exactly.
- Figures calculated from the customer's answers go in number blocks with computedFrom listing the facts used, and factRef null.
- Include every warning the catalogue marks as required, word for word, as disclosure blocks outside any branch.
- Do not invent rates, limits, bonuses or offers that are not in the catalogue.
- Write in plain English for consumers. Ids use lowercase letters, digits and hyphens.`;

function catalogue(facts: FactVersion[]): string {
  return facts
    .map((f) => {
      const value = f.valueNum ?? JSON.stringify(f.valueText);
      const applies =
        f.kind === "disclosure" ? ` (required when ${JSON.stringify(f.appliesTo)})` : "";
      return `- ${f.key} | ${f.label} | ${f.kind} | ${f.unit} | ${String(value)}${applies}`;
    })
    .join("\n");
}

function dropNulls(block: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(block).filter(([, v]) => v !== null));
}

function toJourneyInput(brief: Brief, draft: Draft): unknown {
  return {
    id: brief.id,
    version: 1,
    title: draft.title,
    product: brief.product,
    ...(brief.borrowerType === undefined ? {} : { borrowerType: brief.borrowerType }),
    ...(brief.rateType === undefined ? {} : { rateType: brief.rateType }),
    publishAt: brief.publishAt,
    screens: draft.screens.map((screen) => ({
      ...screen,
      blocks: screen.blocks.map((block) =>
        block.type === "branch"
          ? { ...block, then: block.then.map(dropNulls), otherwise: block.otherwise.map(dropNulls) }
          : dropNulls(block),
      ),
    })),
  };
}

export async function draftJourney(
  client: Anthropic,
  brief: Brief,
  facts: FactVersion[],
): Promise<DraftOutcome> {
  const response = await client.beta.messages.parse({
    model: DRAFT_MODEL,
    max_tokens: MAX_TOKENS,
    // On a safety decline, let the API retry on its default fallback model.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "medium", format: betaZodOutputFormat(DraftSchema) },
    system: SYSTEM,
    messages: [
      {
        role: "user",
        content: `Fact catalogue in force on ${brief.publishAt} (key | label | kind | unit | value):\n${catalogue(facts)}\n\nJourney attributes: product=${brief.product}, borrowerType=${brief.borrowerType ?? "n/a"}, rateType=${brief.rateType ?? "n/a"}.\n\nBrief: ${brief.brief}`,
      },
    ],
  });
  const tokens: Tokens = {
    inputTokens: response.usage.input_tokens,
    outputTokens: response.usage.output_tokens,
  };
  if (response.stop_reason === "refusal") {
    return { kind: "refused", detail: response.stop_details?.category ?? "no category", ...tokens };
  }
  if (response.stop_reason === "max_tokens") {
    return { kind: "truncated", detail: "hit max_tokens", ...tokens };
  }
  const draft = response.parsed_output;
  if (draft === null) return { kind: "unparsed", detail: "no parsed output", ...tokens };
  const parsed = parseJourney(toJourneyInput(brief, draft));
  return parsed.ok
    ? { kind: "journey", journey: parsed.journey, ...tokens }
    : { kind: "invalid", issues: parsed.issues, ...tokens };
}
