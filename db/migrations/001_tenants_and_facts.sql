-- Tenants and the bitemporal facts table.
-- Runs as factgate_owner with search_path = factgate, public.

CREATE TABLE tenants (
  id             uuid PRIMARY KEY,
  name           text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  -- Only a hash of each API key is stored. NULL means the tenant cannot call the API.
  api_key_sha256 bytea UNIQUE CHECK (octet_length(api_key_sha256) = 32),
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- Shared regulatory reference data lives under one reserved tenant.
CREATE FUNCTION regulator_tenant_id() RETURNS uuid
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT '00000000-0000-4000-8000-000000000001'::uuid $$;

-- The tenant for the current transaction, set by the app with
-- set_config('factgate.tenant_id', $1, true), the parameterised form of SET LOCAL.
-- Unset means NULL, and NULL matches no row.
CREATE FUNCTION current_tenant_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('factgate.tenant_id', true), '')::uuid $$;

CREATE TYPE fact_kind AS ENUM ('cap', 'floor', 'rate', 'allowance', 'disclosure');
CREATE TYPE fact_unit AS ENUM ('percent', 'multiple', 'eur', 'years', 'text');

CREATE TABLE facts (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id   uuid NOT NULL DEFAULT current_tenant_id() REFERENCES tenants (id),
  fact_key    text NOT NULL CHECK (fact_key ~ '^[a-z0-9]+(\.[a-z0-9_-]+)+$'),
  label       text NOT NULL CHECK (length(label) BETWEEN 1 AND 300),
  kind        fact_kind NOT NULL,
  unit        fact_unit NOT NULL,
  value_num   numeric,
  value_text  text CHECK (length(value_text) <= 5000),
  applies_to  jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(applies_to) = 'object'),
  source_url  text CHECK (source_url ~ '^https://'),
  -- Valid time: when the fact is true in the world.
  valid       tstzrange NOT NULL CHECK (NOT isempty(valid) AND NOT lower_inf(valid)),
  -- Recorded time: when we believed it. Open upper bound = still believed.
  recorded    tstzrange NOT NULL DEFAULT tstzrange(now(), NULL, '[)')
              CHECK (NOT isempty(recorded) AND NOT lower_inf(recorded)),
  CHECK ((kind = 'disclosure') = (unit = 'text')),
  CHECK (
    (unit = 'text' AND value_text IS NOT NULL AND value_num IS NULL)
    OR (unit <> 'text' AND value_num IS NOT NULL AND value_text IS NULL)
  ),
  -- Among the rows we currently believe, a fact has one value at any instant.
  -- Superseded rows (closed recorded range) may overlap: they are history.
  CONSTRAINT facts_no_overlap
    EXCLUDE USING gist (tenant_id WITH =, fact_key WITH =, valid WITH &&)
    WHERE (upper_inf(recorded))
    DEFERRABLE INITIALLY IMMEDIATE
);

-- Serves "as of valid time V, as known at recorded time K" lookups.
CREATE INDEX facts_as_of ON facts USING gist (tenant_id, fact_key, valid, recorded);

-- History is immutable. The only change allowed is closing the recorded range
-- of a row we currently believe, which is how a row gets superseded.
CREATE FUNCTION facts_guard_update() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NOT upper_inf(OLD.recorded) THEN
    RAISE EXCEPTION 'fact % is already superseded; history cannot change', OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.tenant_id, NEW.fact_key, NEW.label, NEW.kind, NEW.unit, NEW.value_num, NEW.value_text,
      NEW.applies_to, NEW.source_url, NEW.valid)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.fact_key, OLD.label, OLD.kind, OLD.unit, OLD.value_num, OLD.value_text,
      OLD.applies_to, OLD.source_url, OLD.valid)
     OR lower(NEW.recorded) <> lower(OLD.recorded)
     OR upper_inf(NEW.recorded) THEN
    RAISE EXCEPTION 'fact %: an update may only close the recorded range', OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER facts_guard_update BEFORE UPDATE ON facts
  FOR EACH ROW EXECUTE FUNCTION facts_guard_update();

CREATE FUNCTION reject_change() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed: the table is append-only', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE TRIGGER facts_no_delete BEFORE DELETE ON facts
  FOR EACH ROW EXECUTE FUNCTION reject_change();
CREATE TRIGGER facts_no_truncate BEFORE TRUNCATE ON facts
  FOR EACH STATEMENT EXECUTE FUNCTION reject_change();
