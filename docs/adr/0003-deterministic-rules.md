# ADR 0003: Deterministic rules decide; an LLM may only draft

Status: accepted

## Context

An LLM can draft a journey quickly, and an LLM can also be asked "is this journey compliant?". A reviewer at a bank needs to know why a journey was blocked, needs the same input to give the same answer next week, and needs to trace each decision to specific facts.

## Decision

The gate is plain TypeScript with no model calls. Given a journey and a fact snapshot it always returns the same findings. Each finding has a rule id, a severity, the location in the journey (screen, block and the branch conditions a customer must meet to see it), and a sentence a non-engineer can act on.

The optional LLM step (`src/llm/draft.ts`, `claude-sonnet-5-5`) only produces drafts. Each draft is validated against the full journey schema and then gated exactly like a hand-built journey. Nothing in the gate imports the LLM module.

## Alternatives considered

LLM as judge. It is better at reading paraphrased text, which is where the rules are weakest: numbers written as words, euro amounts in free text. But its answers vary between runs, it cannot point at a fact version, and its mistakes are hard to explain to an auditor.

LLM as a second opinion that can only add warnings. Possible later. It would sit after the rules and could not turn a block into a pass.

## Consequences

The rules miss what they do not parse. The evaluation's hard cases measure that: numbers written in words, euro amounts and years in free text. Those misses are listed in `results/eval.md` and in the README's limits section. Extending the extractor, or requiring builders to put every figure in a number block, closes the gap without giving up determinism.
