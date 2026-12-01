import type { Block, ClaimKind, Condition, Journey, NumberUnit } from "./schema.js";

/** Where something sits in a journey, in terms a reviewer can follow. */
export interface Location {
  screenId: string;
  screenTitle: string;
  blockId: string;
  /** JSON-ish path, e.g. screens[1].blocks[0].then[2] */
  path: string;
  /** Conditions that must hold for a customer to see this block. */
  conditions: Condition[];
}

export interface Claim {
  location: Location;
  origin: "number" | "text";
  value: number;
  unit: NumberUnit;
  kind: ClaimKind;
  /** Exact fact the author linked (number blocks only). */
  factRef?: string | undefined;
  /** Facts the surrounding text cites (text blocks only). */
  candidateRefs: string[];
  /** The text as written, for the report. */
  raw: string;
}

export interface ComputedFigure {
  location: Location;
  label: string;
  factKeys: string[];
}

export interface DisclosureText {
  location: Location;
  text: string;
}

export interface Extraction {
  claims: Claim[];
  computed: ComputedFigure[];
  /** Every disclosure or text block, with where it appears. */
  texts: DisclosureText[];
  /** Normalised texts that every customer sees whatever they answer. */
  alwaysShownTexts: Set<string>;
}

const PERCENT = /(\d+(?:\.\d+)?)\s?(?:%|per\s?cent\b)/gi;
const MULTIPLE = /(\d+(?:\.\d+)?)\s?(?:x|×|times)(?![a-z])/gi;
const MAX_WORDS = /(up to|maximum|max\.?|at most|no more than|as much as)\s*(?:of\s*)?$/i;
const MIN_WORDS = /(at least|minimum|min\.?|no less than)\s*(?:of\s*)?$/i;
const QUALIFIER_WINDOW = 40;

export function normaliseText(text: string): string {
  return text
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!]+$/, "")
    .toLowerCase();
}

function qualifierFor(text: string, matchIndex: number): ClaimKind {
  const before = text.slice(Math.max(0, matchIndex - QUALIFIER_WINDOW), matchIndex);
  if (MAX_WORDS.test(before)) return "max";
  if (MIN_WORDS.test(before)) return "min";
  return "equals";
}

/** Pull percentages and income multiples out of free text. Euro amounts and years are ignored. */
export function numbersInText(
  text: string,
): { value: number; unit: NumberUnit; raw: string; kind: ClaimKind }[] {
  const found: { value: number; unit: NumberUnit; raw: string; kind: ClaimKind; index: number }[] =
    [];
  for (const [pattern, unit] of [
    [PERCENT, "percent"],
    [MULTIPLE, "multiple"],
  ] as const) {
    for (const match of text.matchAll(pattern)) {
      const digits = match[1];
      if (digits === undefined) continue;
      found.push({
        value: Number(digits),
        unit,
        raw: match[0],
        kind: qualifierFor(text, match.index),
        index: match.index,
      });
    }
  }
  return found
    .sort((a, b) => a.index - b.index)
    .map(({ value, unit, raw, kind }) => ({ value, unit, raw, kind }));
}

interface WalkContext {
  screenId: string;
  screenTitle: string;
  conditions: Condition[];
}

function negate(condition: Condition): Condition {
  const opposite = { eq: "neq", neq: "eq", gt: "lte", gte: "lt", lt: "gte", lte: "gt" } as const;
  return { ...condition, op: opposite[condition.op] };
}

/** Texts shown on every path through these blocks. */
function textsOnEveryPath(blocks: Block[]): Set<string> {
  const shown = new Set<string>();
  for (const block of blocks) {
    if (block.type === "disclosure" || block.type === "text") {
      shown.add(normaliseText(block.text));
    } else if (block.type === "branch") {
      const thenTexts = textsOnEveryPath(block.then);
      const elseTexts = textsOnEveryPath(block.otherwise ?? []);
      for (const text of thenTexts) if (elseTexts.has(text)) shown.add(text);
    }
  }
  return shown;
}

function walk(blocks: Block[], basePath: string, ctx: WalkContext, out: Extraction): void {
  blocks.forEach((block, index) => {
    const path = `${basePath}[${index}]`;
    const location: Location = {
      screenId: ctx.screenId,
      screenTitle: ctx.screenTitle,
      blockId: block.id,
      path,
      conditions: ctx.conditions,
    };
    switch (block.type) {
      case "number":
        if (block.computedFrom !== undefined && block.factRef === undefined) {
          out.computed.push({ location, label: block.label, factKeys: block.computedFrom });
          break;
        }
        out.claims.push({
          location,
          origin: "number",
          value: block.value,
          unit: block.unit,
          kind: block.claim ?? "equals",
          factRef: block.factRef,
          candidateRefs: [],
          raw: `${block.label}: ${block.value}`,
        });
        break;
      case "text":
        out.texts.push({ location, text: block.text });
        for (const found of numbersInText(block.text)) {
          out.claims.push({
            location,
            origin: "text",
            value: found.value,
            unit: found.unit,
            kind: found.kind,
            candidateRefs: block.factRefs ?? [],
            raw: found.raw,
          });
        }
        break;
      case "disclosure":
        out.texts.push({ location, text: block.text });
        break;
      case "branch":
        walk(
          block.then,
          `${path}.then`,
          { ...ctx, conditions: [...ctx.conditions, block.when] },
          out,
        );
        walk(
          block.otherwise ?? [],
          `${path}.otherwise`,
          { ...ctx, conditions: [...ctx.conditions, negate(block.when)] },
          out,
        );
        break;
    }
  });
}

export function extract(journey: Journey): Extraction {
  const out: Extraction = { claims: [], computed: [], texts: [], alwaysShownTexts: new Set() };
  journey.screens.forEach((screen, index) => {
    walk(
      screen.blocks,
      `screens[${index}].blocks`,
      { screenId: screen.id, screenTitle: screen.title, conditions: [] },
      out,
    );
    for (const text of textsOnEveryPath(screen.blocks)) out.alwaysShownTexts.add(text);
  });
  return out;
}

const OP_WORDS = {
  eq: "is",
  neq: "is not",
  gt: "is more than",
  gte: "is at least",
  lt: "is less than",
  lte: "is at most",
} as const;

export function describeCondition(condition: Condition): string {
  return `${condition.field} ${OP_WORDS[condition.op]} ${String(condition.value)}`;
}

export function describeLocation(location: Location): string {
  const where = `screen "${location.screenTitle}", block "${location.blockId}"`;
  if (location.conditions.length === 0) return where;
  return `${where} (shown only when ${location.conditions.map(describeCondition).join(" and ")})`;
}
