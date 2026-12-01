# ADR 0002: Tenant isolation with Postgres row-level security

Status: accepted

## Context

Each bank or insurer (tenant) has its own facts, journeys and audit trail. A bank's security questionnaire will ask how isolation is enforced and what happens if application code has a bug. Filtering by `tenant_id` in every query depends on every query being right.

## Decision

Isolation lives in the database:

- Every tenant table has RLS enabled and forced, so even the table owner is subject to the policies.
- The application connects as `factgate_app`, which owns no tables, is not a superuser and has `NOBYPASSRLS`.
- Each request runs in one transaction that sets the tenant with `set_config('factgate.tenant_id', $1, true)`. That is `SET LOCAL` with a bind parameter: it ends at COMMIT or ROLLBACK, so a pooled connection cannot carry a tenant into the next request. A tenant id that is not a UUID is rejected before any query runs.
- Policies compare `tenant_id` with `current_tenant_id()`, which returns NULL when nothing is set, and NULL matches no row.
- Shared regulatory facts sit under one reserved tenant id. Every tenant can read them. The app role cannot write them, even if it sets the tenant to the regulator id.
- API keys are stored as SHA-256 hashes. A `SECURITY DEFINER` function maps a key hash to a tenant, so authentication never needs to read other tenants' rows.
- The app can only insert specific columns into `facts`. It cannot set `recorded`, so it cannot backdate when something was learned.

## Alternatives considered

A database or schema per tenant. Stronger blast-radius isolation, but migrations and connection pools multiply with each tenant. It is worth revisiting for a tenant whose contract requires it.

Application-side filtering only. Simpler, but one missed `WHERE` clause leaks data, and nothing in the database would catch it.

## Consequences

`test/integration/rls.test.ts` checks the guarantees directly. A cross-tenant read returns zero rows. A cross-tenant insert fails with a row-level security error. A cross-tenant update affects zero rows. Writing as the regulator fails. The app role cannot disable RLS. The tenant setting does not survive on pooled connections. The cost is that every request needs a transaction, and the owner role must also set a tenant to write.
