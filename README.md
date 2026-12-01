# factgate

A compliance gate for customer-facing financial journeys. Before a journey goes live, factgate checks every number and required warning in it against facts stored in PostgreSQL, and blocks it with a report a reviewer can read.

[![CI](https://github.com/Umer-2612/factgate/actions/workflows/ci.yml/badge.svg)](https://github.com/Umer-2612/factgate/actions/workflows/ci.yml)

## The problem

Banks and insurers build customer journeys (a mortgage affordability check, a savings planner) in no-code tools, and more and more of the first draft comes from an LLM. Those journeys show customers numbers: a rate, a loan-to-income limit, a minimum deposit. They also have to carry warnings whose exact wording a regulator sets. Any of those can be wrong on the day the journey goes live. A rate changed last week. A limit was recalibrated. A warning was reworded when a new code came into force. A branch shows some customers a "special rate" that nobody signed off.

factgate treats a journey as data. It finds every claim, works out which customers can see it, and compares it with the fact that was in force on the publish date, as the lender knew it at the time. If anything is off, the journey is blocked and the report says what, where, and what the right value is. Every decision is recorded, so the team can later answer "what did customers see on 3 March, and what was it based on?"

## What it checks

| Rule                           | Blocks?      | What it catches                                                                                                            |
| ------------------------------ | ------------ | -------------------------------------------------------------------------------------------------------------------------- |
| FG001 number-mismatch          | yes          | A number that does not match the fact in force on the publish date                                                         |
| FG002 stale-fact               | yes          | A number or warning that matches an older version of the fact: replaced in valid time, or corrected later in recorded time |
| FG003 missing-disclosure       | yes          | A required warning that is missing, reworded, or shown on only some branches                                               |
| FG004 exceeds-regulatory-limit | yes          | A stated limit looser than the cap (or a deposit below the floor)                                                          |
| FG005 unbacked-number          | yes          | A number customers can see with no fact behind it, including numbers that only appear on one branch                        |
| FG006 fact-expiring            | no (warning) | A fact the journey uses changes within 30 days of going live                                                               |

Example finding, from `npm run demo`:

> FG002 error: At screen "Our variable rate", block "w-var" the journey uses an old version of "Variable-rate warning for mortgages" (the wording in force from 1 January 2020 until 24 March 2026). From 24 March 2026 the required wording is: "Warning: Your interest rate may increase and the amount of your mortgage repayments may increase as a result."

## Architecture

```mermaid
flowchart LR
  builder["Journey builder<br/>or LLM draft"] -->|POST /v1/gate<br/>Bearer API key| api["Fastify API<br/>zod validation, rate limit"]
  api --> parse["Parse and extract<br/>claims, warnings, branch conditions"]
  api -->|tenant set with SET LOCAL<br/>per transaction| pg[("PostgreSQL 17")]
  pg -->|as-of snapshot:<br/>valid at publish date,<br/>known at now| rules["Deterministic rules<br/>FG001 to FG006"]
  parse --> rules
  rules -->|decision, findings,<br/>fact version ids| audit["journeys + gate_decisions<br/>append-only, hash-chained"]
  audit --> pg
  subgraph pg_inside [Inside Postgres]
    facts["facts<br/>tstzrange valid + recorded<br/>exclusion constraint"]
    rls["RLS on every table<br/>app role owns nothing"]
  end
  pg --- pg_inside
```

The gate runs in one transaction per request: read the fact snapshot, evaluate, store the journey version, append the decision. Either all of it commits or none of it does.

The rules (`src/rules`) are pure functions of a journey and a fact snapshot. They have no I/O, so they are unit tested without a database, and the evaluation runs them both in memory and through Postgres to check the two agree.

## The SQL that matters

All of it is in `db/migrations` and `src/facts/pg-facts.ts` / `src/audit/pg-audit.ts`, written with `pg` and no ORM.

Facts have a valid range and a recorded range. Among the rows we currently believe, a fact has one value at any instant:

```sql
CREATE TABLE facts (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id   uuid NOT NULL DEFAULT current_tenant_id() REFERENCES tenants (id),
  fact_key    text NOT NULL,
  ...
  valid       tstzrange NOT NULL,                                  -- true in the world
  recorded    tstzrange NOT NULL DEFAULT tstzrange(now(), NULL),   -- when we believed it
  CONSTRAINT facts_no_overlap
    EXCLUDE USING gist (tenant_id WITH =, fact_key WITH =, valid WITH &&)
    WHERE (upper_inf(recorded))
    DEFERRABLE INITIALLY IMMEDIATE
);
```

The as-of read: what was true at valid time `$1`, as we knew it at recorded time `$2`. RLS limits rows to the caller's tenant plus the shared regulatory facts:

```sql
SELECT ... FROM facts
 WHERE valid @> $1::timestamptz
   AND recorded @> $2::timestamptz
   AND (fact_key = ANY($3::text[]) OR kind = 'disclosure');
```

Changing a fact for a period, in one statement. It closes the overlapping beliefs, re-inserts the parts outside the new period (a multirange difference can leave a piece on each side), and inserts the new row:

```sql
WITH period AS (SELECT tstzrange($7, $8, '[)') AS p),
closed AS (
  UPDATE facts f SET recorded = tstzrange(lower(f.recorded), now(), '[)')
    FROM period
   WHERE f.fact_key = $1 AND upper_inf(f.recorded) AND f.valid && period.p
  RETURNING f.*
), remainders AS (
  INSERT INTO facts (tenant_id, fact_key, ..., valid)
  SELECT c.tenant_id, c.fact_key, ..., piece
    FROM closed c CROSS JOIN period
   CROSS JOIN LATERAL unnest(tstzmultirange(c.valid) - tstzmultirange(period.p)) AS piece
)
INSERT INTO facts (fact_key, ..., valid) SELECT $1, ..., period.p FROM period;
```

Row-level security, forced so the owner obeys it too. The app role is not the owner, has `NOBYPASSRLS`, and can never write regulatory rows:

```sql
CREATE FUNCTION current_tenant_id() RETURNS uuid LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('factgate.tenant_id', true), '')::uuid $$;

ALTER TABLE facts ENABLE ROW LEVEL SECURITY;
ALTER TABLE facts FORCE ROW LEVEL SECURITY;

CREATE POLICY facts_read ON facts FOR SELECT
  USING (tenant_id = current_tenant_id() OR tenant_id = regulator_tenant_id());
CREATE POLICY facts_app_insert ON facts FOR INSERT TO factgate_app
  WITH CHECK (tenant_id = current_tenant_id() AND tenant_id <> regulator_tenant_id());

-- the app cannot backdate when it learned something
GRANT INSERT (tenant_id, fact_key, label, kind, unit, value_num, value_text, applies_to, source_url, valid)
  ON facts TO factgate_app;
```

The app sets the tenant per transaction with `SELECT set_config('factgate.tenant_id', $1, true)`, the parameterised form of `SET LOCAL`, so the setting ends at COMMIT and a pooled connection never carries it over.

What customers saw in journey J on date D, and whether the facts behind it were still true that day:

```sql
WITH live AS (
  SELECT d.* FROM gate_decisions d
   WHERE d.journey_id = $1 AND d.decision = 'pass'
     AND greatest(d.publish_at, d.decided_at) <= $2::timestamptz
   ORDER BY greatest(d.publish_at, d.decided_at) DESC, d.id DESC
   LIMIT 1
)
SELECT live.journey_version, j.doc, f.fact_key,
       coalesce(f.value_num::text, f.value_text) AS value_used,
       f.valid @> $2::timestamptz                AS still_in_force_on_date,
       coalesce(on_date.value_num::text, on_date.value_text) AS value_on_date
  FROM live
  JOIN journeys j ON (j.tenant_id, j.journey_id, j.version) = (live.tenant_id, live.journey_id, live.journey_version)
  LEFT JOIN LATERAL unnest(live.fact_ids) AS used(fact_id) ON true
  LEFT JOIN facts f ON f.id = used.fact_id
  LEFT JOIN LATERAL (
    SELECT c.value_num, c.value_text FROM facts c
     WHERE c.tenant_id = f.tenant_id AND c.fact_key = f.fact_key
       AND c.valid @> $2::timestamptz AND c.recorded @> now()
  ) AS on_date ON true;
```

The audit tables reject UPDATE, DELETE and TRUNCATE by privilege and by trigger. Each decision is hash-chained to the previous one for the same tenant, and `GET /v1/audit/verify` recomputes the chain with `lag()` over the chain sequence.

## Real rules in the seed data

The demo has one fictional Irish lender ("Example Lender IE") plus shared regulatory facts. The regulatory values were checked against official Central Bank of Ireland pages on 1 December 2026. Sources are cited per row in `src/facts/demo-facts.ts`.

| Fact                                               | Value                                                                                                                                                                                                             | Source                                                                                                                                                                                                                                                                                                                             |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Loan-to-income limit, first-time buyers            | 4x gross income from 1 Jan 2023 (3.5x before)                                                                                                                                                                     | [Mortgage measures](https://www.centralbank.ie/financial-system/financial-stability/macro-prudential-policy/mortgage-measures), [Oct 2022 framework](https://www.centralbank.ie/docs/default-source/financial-system/financial-stability/macroprudential-policy/mortgage-measures/framework-macroprudential-mortgage-measures.pdf) |
| Loan-to-income limit, second and subsequent buyers | 3.5x                                                                                                                                                                                                              | Mortgage measures                                                                                                                                                                                                                                                                                                                  |
| Buy-to-let                                         | No LTI limit; 70% LTV (30% deposit)                                                                                                                                                                               | Mortgage measures                                                                                                                                                                                                                                                                                                                  |
| Loan-to-value limit, first-time buyers             | 90% (10% deposit)                                                                                                                                                                                                 | Mortgage measures                                                                                                                                                                                                                                                                                                                  |
| Loan-to-value limit, second and subsequent buyers  | 90% from 1 Jan 2023 (80% before)                                                                                                                                                                                  | Oct 2022 framework                                                                                                                                                                                                                                                                                                                 |
| Share of lending allowed above the limits          | 15% FTB, 15% SSB, 10% BTL                                                                                                                                                                                         | Mortgage measures                                                                                                                                                                                                                                                                                                                  |
| Repayments warning                                 | "Warning: If you do not keep up your repayments you may lose your home."                                                                                                                                          | CPC 2012 provision 9.19; [Consumer Protection Regulations 2025](https://www.centralbank.ie/regulation/consumer-protection/consumer-protection-code/section-48-regulations/part-3-consumer-banking--credit--arrears-and-certain-other-financial-arrangements), Reg. 194(2)                                                          |
| Variable-rate warning                              | Until 24 Mar 2026: "Warning: The cost of your monthly repayments may increase." From 24 Mar 2026: "Warning: Your interest rate may increase and the amount of your mortgage repayments may increase as a result." | [CPC 2012 consolidation](https://www.centralbank.ie/docs/default-source/regulation/consumer-protection/other-codes-of-conduct/unofficial-consolidation-of-the-consumer-protection-code.pdf) 9.26; 2025 Regulations, Reg. 194(4)                                                                                                    |
| Total-cost warning                                 | "Warning: You should consider the total cost of the mortgage and any applicable incentive included in a mortgage offer." (from 24 Mar 2026)                                                                       | 2025 Regulations, Reg. 194(3)                                                                                                                                                                                                                                                                                                      |
| Early repayment warning, fixed rate                | "Warning: You may have to pay charges if you pay off a fixed-rate loan early."                                                                                                                                    | CPC 2012 9.22; 2025 Regulations, Reg. 152                                                                                                                                                                                                                                                                                          |

What is not verified, and is labelled as such in the seed file:

- Start dates before 2023. The values in force just before 1 January 2023 are verified. The 1 January 2020 start date on those rows is a demo lower bound.
- Applying the total-cost warning to every residential mortgage journey, and the fixed-rate early repayment warning to fixed-rate mortgages, is my reading of the regulations, not legal advice.
- Every lender rate (3.95% APRC, 4.45% variable, 2.5% AER and so on) is made up for a fictional lender.

## Evaluation

`npm run eval` scores the gate against a labelled corpus of 148 journeys (`eval/corpus.json`, generated by `npm run eval:corpus` from a fixed seed). There are 39 clean journeys and 109 with one planted defect each, labelled with the rule it should trip and the block it sits in. Full output with every miss is in [`results/eval.md`](results/eval.md).

| Rule                     | Planted | Caught | Missed | False positives | Recall | Precision |
| ------------------------ | ------- | ------ | ------ | --------------- | ------ | --------- |
| FG001 number-mismatch    | 20      | 20     | 0      | 0               | 100%   | 100%      |
| FG002 stale-fact         | 22      | 22     | 0      | 0               | 100%   | 100%      |
| FG003 missing-disclosure | 22      | 22     | 0      | 0               | 100%   | 100%      |
| FG004 exceeds-limit      | 23      | 20     | 3      | 0               | 87.0%  | 100%      |
| FG005 unbacked-number    | 22      | 20     | 2      | 1               | 90.9%  | 95.2%     |
| All                      | 109     | 104    | 5      | 1               | 95.4%  | 99.0%     |

At journey level, 38 of 39 clean journeys passed and 104 of 109 defective journeys were blocked. All 87 caught defects that have a location were reported at the block where they were planted. With `--db` the same 148 cases also ran through the Postgres as-of query, and the findings matched the in-memory run exactly.

How to read this honestly:

- The 100 generated cases score 100%. I wrote both the generator and the rules, so the generator only produces defects the rules were designed for. That number shows the rules do what they say. It does not show how they handle journeys written by someone else.
- The 12 hand-written hard cases are the useful part. The gate caught 4 of the 9 planted defects there and raised 1 false positive. It misses numbers written as words ("four and a half times your income"). It also misses euro amounts and years in free text ("€2,000 cashback", "up to 40 years"). It flags "Apply 100% online" as an unbacked number.
- LLM drafting was not measured. `ANTHROPIC_API_KEY` was not set when this was built, so `results/llm-drafts.md` says "not run" and contains no numbers. With a key, `npm run eval:llm` drafts 10 journeys from `eval/briefs.json` with `claude-sonnet-5-5`, gates them, and writes how many were blocked and why.

## Running it

Requirements: Node 22+, and either Docker or a local Postgres 17.

```bash
cp .env.example .env          # then change the placeholder values
docker compose up --build     # Postgres 17 + API on 127.0.0.1:3000, 256 MB each
```

The API container runs migrations and the seed on start (both are idempotent). Without Docker, point `ADMIN_DATABASE_URL` at a Postgres you can create roles in, then:

```bash
npm ci
npm run db:setup     # migrate + seed (ADMIN_DATABASE_URL, APP_DB_PASSWORD, DEMO_API_KEY_*)
npm run dev          # API (DATABASE_URL uses the factgate_app role)
npm run demo         # three example journeys: one pass, two blocks
npm run eval         # writes results/eval.md
```

Gate a journey over HTTP:

```bash
curl -s localhost:3000/v1/gate \
  -H "authorization: Bearer $DEMO_API_KEY_IE" -H 'content-type: application/json' \
  -d "{\"journey\": $(cat examples/savings-unbacked-branch.json)}"
```

| Method and path                            | What it does                                                  |
| ------------------------------------------ | ------------------------------------------------------------- |
| `GET /healthz`                             | Liveness, checks the database                                 |
| `POST /v1/gate`                            | Check a journey, record the decision, return findings         |
| `GET /v1/facts?keys=a,b&validAt=&knownAt=` | Facts as of a valid time, as known at a recorded time         |
| `GET /v1/facts/:key/history`               | Every version of a fact on both time axes                     |
| `POST /v1/facts`                           | Assert a new value for a period (supersedes overlapping rows) |
| `GET /v1/audit/journeys/:id/shown?on=`     | What customers saw on a date and which facts backed it        |
| `GET /v1/audit/journeys/:id/decisions`     | Decision history for a journey                                |
| `GET /v1/audit/verify`                     | Recompute the tenant's hash chain                             |

Every request body, query and path parameter is validated with zod. Errors share one shape (`{ error: { code, message, details? } }`) and internal error text never reaches the client.

## Tests

77 tests: unit tests for extraction and rules, and integration tests against a real Postgres for RLS, bitemporal reads, the audit log and the HTTP API. CI runs them against `postgres:17-alpine`. Locally I ran them against Postgres 18.

```bash
ADMIN_DATABASE_URL=postgres://postgres:<pw>@localhost:5432/postgres npm run coverage
```

Coverage on the last full local run: 94.26% of statements, 95.60% of lines, 92.95% of functions, 82.42% of branches. CI prints the figures in the job summary of the `integration` job.

Things the integration tests prove, with the file to read:

- A tenant reading another tenant's facts, journeys or decisions gets zero rows. Writing into another tenant fails with a row-level security error. (`test/integration/rls.test.ts`)
- The app role is not the owner, not a superuser, has no BYPASSRLS, cannot disable RLS, and cannot write regulatory facts or backdate recorded time. (`rls.test.ts`)
- Overlapping current values are rejected by the exclusion constraint (SQLSTATE 23P01), and superseding part of a period leaves the old belief queryable. (`test/integration/facts.test.ts`)
- UPDATE, DELETE and TRUNCATE on the audit log fail for the app role and for the owner. A superuser edit made with triggers disabled is caught by the hash chain. The chain stays intact under concurrent gate runs. (`test/integration/audit.test.ts`)

## Limits

- The extractor reads digits only: percentages and income multiples in text, and every number block. Numbers in words, euro amounts and years in free text are not checked (see the evaluation). Journey builders should put figures in number blocks.
- Warnings are matched word for word after normalising case, whitespace, quotes and the final full stop. That is deliberate, since the regulations set exact wording, but a harmless change such as "don't" for "do not" will be flagged.
- Branch conditions are recorded and shown to the reviewer but not solved. A branch that no customer can reach is still checked.
- The hash chain detects tampering inside the database but cannot stop a superuser. Anchoring the latest hash outside the database is not built.
- One tenant per API key. There is no user-level authorisation, no key rotation endpoint, and the rate limit is in memory per process.
- The regulatory data covers the Irish mortgage measures and a handful of Consumer Protection Code warnings. It is not a complete compliance rule set and is not legal advice.

## Decisions

- [ADR 0001: Store facts bitemporally in Postgres](docs/adr/0001-bitemporal-facts.md)
- [ADR 0002: Tenant isolation with row-level security](docs/adr/0002-row-level-security.md)
- [ADR 0003: Deterministic rules decide; an LLM may only draft](docs/adr/0003-deterministic-rules.md)
- [ADR 0004: Append-only, hash-chained audit log](docs/adr/0004-append-only-audit-log.md)

## License

MIT
