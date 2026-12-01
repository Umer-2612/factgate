import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { DRAFT_MODEL, draftJourney, type Brief } from "../../src/llm/draft.js";

const brief: Brief = {
  id: "llm-test",
  product: "mortgage",
  borrowerType: "ftb",
  rateType: "fixed",
  publishAt: "2026-06-01T09:00:00Z",
  brief: "test",
};

function fakeClient(response: Record<string, unknown>): {
  client: Anthropic;
  calls: Record<string, unknown>[];
} {
  const calls: Record<string, unknown>[] = [];
  const client = {
    beta: {
      messages: {
        parse: (params: Record<string, unknown>) => {
          calls.push(params);
          return Promise.resolve({
            usage: { input_tokens: 10, output_tokens: 20 },
            stop_details: null,
            ...response,
          });
        },
      },
    },
  } as unknown as Anthropic;
  return { client, calls };
}

const draft = {
  title: "Draft",
  screens: [
    {
      id: "s",
      title: "Screen",
      blocks: [
        {
          type: "number",
          id: "aprc",
          label: "APRC",
          value: 3.95,
          unit: "percent",
          factRef: "lender.mortgage.fixed3.aprc",
          computedFrom: null,
          claim: "equals",
        },
        {
          type: "branch",
          id: "b",
          when: { field: "age", op: "lt", value: 40 },
          then: [{ type: "text", id: "t", text: "hi", factRefs: [] }],
          otherwise: [],
        },
      ],
    },
  ],
};

describe("draftJourney", () => {
  it("asks the configured model with a fallback and returns a validated journey", async () => {
    const { client, calls } = fakeClient({ stop_reason: "end_turn", parsed_output: draft });
    const outcome = await draftJourney(client, brief, []);
    expect(calls[0]).toMatchObject({ model: DRAFT_MODEL, fallbacks: "default" });
    expect(outcome.kind).toBe("journey");
    if (outcome.kind === "journey") {
      expect(outcome.journey.screens[0]?.blocks[0]).not.toHaveProperty("computedFrom");
      expect(outcome.journey.borrowerType).toBe("ftb");
    }
  });

  it("reports refusals and truncation instead of guessing", async () => {
    expect(
      (
        await draftJourney(
          fakeClient({
            stop_reason: "refusal",
            stop_details: { category: "cyber" },
            parsed_output: null,
          }).client,
          brief,
          [],
        )
      ).kind,
    ).toBe("refused");
    expect(
      (
        await draftJourney(
          fakeClient({ stop_reason: "max_tokens", parsed_output: null }).client,
          brief,
          [],
        )
      ).kind,
    ).toBe("truncated");
    expect(
      (
        await draftJourney(
          fakeClient({ stop_reason: "end_turn", parsed_output: null }).client,
          brief,
          [],
        )
      ).kind,
    ).toBe("unparsed");
  });

  it("rejects a draft that breaks the full journey schema", async () => {
    const bad = { ...draft, screens: [{ ...draft.screens[0], id: "has spaces" }] };
    const outcome = await draftJourney(
      fakeClient({ stop_reason: "end_turn", parsed_output: bad }).client,
      brief,
      [],
    );
    expect(outcome.kind).toBe("invalid");
  });
});
