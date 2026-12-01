import { z } from "zod";

/**
 * A journey is the JSON document a no-code builder (or an LLM) produces for one
 * customer-facing flow. factgate only needs the parts that can make a claim:
 * numbers, free text, required warnings and the conditions that decide what a
 * customer actually sees.
 */

const ID = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[a-z0-9][a-z0-9-_.]*$/i, "ids may use letters, digits, '-', '_' and '.'");

const FACT_KEY = z
  .string()
  .min(3)
  .max(120)
  .regex(/^[a-z0-9]+(\.[a-z0-9_-]+)+$/, "fact keys look like 'cbi.mortgage.lti.ftb'");

export const ConditionSchema = z
  .object({
    field: z.string().min(1).max(100),
    op: z.enum(["eq", "neq", "gt", "gte", "lt", "lte"]),
    value: z.union([z.string().max(200), z.number(), z.boolean()]),
  })
  .strict();
export type Condition = z.infer<typeof ConditionSchema>;

export const NUMBER_UNITS = ["percent", "multiple", "eur", "years"] as const;
export type NumberUnit = (typeof NUMBER_UNITS)[number];

export const CLAIM_KINDS = ["equals", "max", "min"] as const;
export type ClaimKind = (typeof CLAIM_KINDS)[number];

export interface NumberBlock {
  type: "number";
  id: string;
  label: string;
  value: number;
  unit: NumberUnit;
  /** The fact this number states, e.g. "cbi.mortgage.lti.ftb". */
  factRef?: string | undefined;
  /** For figures calculated from customer input: the facts the formula uses. */
  computedFrom?: string[] | undefined;
  claim?: ClaimKind | undefined;
}

export interface TextBlock {
  type: "text";
  id: string;
  text: string;
  /** Facts the sentence cites. Numbers in the text are checked against these. */
  factRefs?: string[] | undefined;
}

export interface DisclosureBlock {
  type: "disclosure";
  id: string;
  text: string;
}

export interface BranchBlock {
  type: "branch";
  id: string;
  when: Condition;
  then: Block[];
  otherwise?: Block[] | undefined;
}

export type Block = NumberBlock | TextBlock | DisclosureBlock | BranchBlock;

const NumberBlockSchema = z
  .object({
    type: z.literal("number"),
    id: ID,
    label: z.string().min(1).max(500),
    value: z.number(),
    unit: z.enum(NUMBER_UNITS),
    factRef: FACT_KEY.optional(),
    computedFrom: z.array(FACT_KEY).max(20).optional(),
    claim: z.enum(CLAIM_KINDS).optional(),
  })
  .strict();

const TextBlockSchema = z
  .object({
    type: z.literal("text"),
    id: ID,
    text: z.string().min(1).max(5000),
    factRefs: z.array(FACT_KEY).max(20).optional(),
  })
  .strict();

const DisclosureBlockSchema = z
  .object({
    type: z.literal("disclosure"),
    id: ID,
    text: z.string().min(1).max(5000),
  })
  .strict();

export const BlockSchema: z.ZodType<Block> = z.lazy(() =>
  z.discriminatedUnion("type", [
    NumberBlockSchema,
    TextBlockSchema,
    DisclosureBlockSchema,
    z
      .object({
        type: z.literal("branch"),
        id: ID,
        when: ConditionSchema,
        then: z.array(BlockSchema).max(200),
        otherwise: z.array(BlockSchema).max(200).optional(),
      })
      .strict(),
  ]),
);

export const ScreenSchema = z
  .object({
    id: ID,
    title: z.string().min(1).max(300),
    blocks: z.array(BlockSchema).max(200),
  })
  .strict();
export type Screen = z.infer<typeof ScreenSchema>;

export const PRODUCTS = ["mortgage", "savings"] as const;
export const BORROWER_TYPES = ["ftb", "ssb", "btl"] as const;
export const RATE_TYPES = ["fixed", "variable"] as const;

export const JourneySchema = z
  .object({
    id: ID,
    version: z.number().int().min(1),
    title: z.string().min(1).max(300),
    product: z.enum(PRODUCTS),
    borrowerType: z.enum(BORROWER_TYPES).optional(),
    rateType: z.enum(RATE_TYPES).optional(),
    /** When the journey goes live. Facts are checked as they stand on this date. */
    publishAt: z.iso.datetime({ offset: true }),
    screens: z.array(ScreenSchema).min(1).max(50),
  })
  .strict();
export type Journey = z.infer<typeof JourneySchema>;

export type ParseResult =
  { ok: true; journey: Journey } | { ok: false; issues: { path: string; message: string }[] };

export function parseJourney(input: unknown): ParseResult {
  const result = JourneySchema.safeParse(input);
  if (result.success) return { ok: true, journey: result.data };
  return {
    ok: false,
    issues: result.error.issues.map((issue) => ({
      path: issue.path.map(String).join("."),
      message: issue.message,
    })),
  };
}
