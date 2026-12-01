# ADR 0004: Append-only, hash-chained audit log

Status: accepted

## Context

Banks and insurers need to answer "what exactly did customers see in journey J on date D, and which facts backed it?", sometimes years later and sometimes in a complaint. The record has to be complete (blocked decisions too) and nobody should be able to edit it without leaving a trace.

## Decision

Every gate run writes the journey version (`journeys`) and one decision row (`gate_decisions`) in the same transaction as the fact reads. The decision stores the findings and the ids of the exact fact versions used.

Both tables are append-only in two independent ways. The app role has no UPDATE, DELETE or TRUNCATE privilege. Triggers also reject those operations for every role, the owner included.

Each decision row carries `seq`, `prev_hash` and `row_hash`, chained per tenant. A trigger takes a per-tenant advisory lock, reads the previous row and computes the hash with one SQL function. The verify query recomputes the chain with `lag()` over `seq`. An early version ordered the chain by the identity `id`. A concurrency test caught that ids can be assigned in a different order from the one the lock serialises, so the chain now has its own `seq`.

"What did customers see on date D" picks the latest passing decision whose publish date and decision time are both on or before D. For each fact version it used, the query reports whether that version was still in force on D and what the fact said on D. That shows drift, such as a rate that changed while the journey stayed live.

## Alternatives considered

Application logs. Easy to write, easy to lose, and not queryable alongside the facts.

An external ledger database. Stronger tamper evidence, but another system to run. The hash chain gives evidence of tampering inside Postgres today. Anchoring the latest hash somewhere outside the database (a WORM bucket, a signed daily digest) is the natural next step.

## Consequences

A superuser can still disable triggers and edit a row. `test/integration/audit.test.ts` does exactly that and shows the verify query naming the edited row. Detection is in place, prevention against a superuser is not, and the README says so.
