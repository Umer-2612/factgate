# ADR 0001: Store facts bitemporally in Postgres

Status: accepted

## Context

A journey makes claims about rates, limits and required warnings. When a bank's compliance team asks "was this journey correct when it went live?", two dates matter. One is the date the claim was about (the publish date). The other is the date we knew the fact. A rate can be corrected after the fact, and a regulator can announce a rule months before it applies. The Consumer Protection Regulations 2025 were published on 24 March 2025 and came into force on 24 March 2026, for example.

## Decision

Each row in `facts` carries two `tstzrange` columns. `valid` is when the fact is true in the world. `recorded` is when we believed it, with an open upper bound for current beliefs. A `btree_gist` exclusion constraint stops two currently believed rows for the same tenant and key from overlapping in valid time:

```sql
EXCLUDE USING gist (tenant_id WITH =, fact_key WITH =, valid WITH &&)
  WHERE (upper_inf(recorded)) DEFERRABLE INITIALLY IMMEDIATE
```

Rows are never updated except to close `recorded`, which a trigger enforces. A new value supersedes old rows in one statement: close the overlapping rows, re-insert the parts outside the new period (a multirange difference), insert the new row. The constraint is deferred for that statement because the three writes in one statement have no guaranteed order.

## Alternatives considered

A single `valid_from` / `valid_to` pair with an `is_current` flag. It answers "what is true now" but cannot answer "what did we believe in January", which is what an audit asks after a correction.

Temporal tables through an extension. Not available on every managed Postgres, and the range types plus an exclusion constraint already give the guarantees needed.

An ORM. The as-of and supersede queries rely on range operators, multiranges and deferred constraints, which ORMs either hide or do not support. The SQL is short enough to keep raw, and tests run it against a real database.

## Consequences

Every read has to say which instant it means on both axes. The gate uses the journey's publish date for valid time and "now" (or a caller-supplied `knownAt`) for recorded time. Storage grows with each correction, which is the point. The seed data uses demo lower bounds for some pre-2023 start dates, and the seed file says which.
