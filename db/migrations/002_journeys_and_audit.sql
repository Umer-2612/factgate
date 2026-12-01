-- Submitted journeys and the append-only, hash-chained audit log of gate decisions.

CREATE TABLE journeys (
  tenant_id     uuid NOT NULL DEFAULT current_tenant_id() REFERENCES tenants (id),
  journey_id    text NOT NULL CHECK (length(journey_id) BETWEEN 1 AND 100),
  version       integer NOT NULL CHECK (version >= 1),
  doc           jsonb NOT NULL,
  doc_sha256    bytea NOT NULL CHECK (octet_length(doc_sha256) = 32),
  submitted_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, journey_id, version)
);

CREATE TRIGGER journeys_no_update BEFORE UPDATE OR DELETE ON journeys
  FOR EACH ROW EXECUTE FUNCTION reject_change();
CREATE TRIGGER journeys_no_truncate BEFORE TRUNCATE ON journeys
  FOR EACH STATEMENT EXECUTE FUNCTION reject_change();

CREATE TABLE gate_decisions (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id        uuid NOT NULL DEFAULT current_tenant_id() REFERENCES tenants (id),
  -- Position in this tenant's chain. Set by the trigger under a lock, so unlike
  -- id it always matches the order in which rows were linked.
  seq              bigint NOT NULL,
  journey_id       text NOT NULL,
  journey_version  integer NOT NULL,
  decision         text NOT NULL CHECK (decision IN ('pass', 'block')),
  publish_at       timestamptz NOT NULL,
  known_at         timestamptz NOT NULL,
  decided_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  findings         jsonb NOT NULL CHECK (jsonb_typeof(findings) = 'array'),
  fact_ids         bigint[] NOT NULL,
  prev_hash        bytea,
  row_hash         bytea NOT NULL,
  FOREIGN KEY (tenant_id, journey_id, journey_version) REFERENCES journeys,
  UNIQUE (tenant_id, seq)
);

CREATE INDEX gate_decisions_journey ON gate_decisions (tenant_id, journey_id, publish_at);

-- One place defines what a row's hash covers, so writing and verifying agree.
-- Timestamps are hashed as epoch seconds so the session time zone cannot change the result.
CREATE FUNCTION gate_decision_hash(
  prev_hash bytea, seq bigint, tenant_id uuid, journey_id text, journey_version integer, decision text,
  publish_at timestamptz, known_at timestamptz, decided_at timestamptz, findings jsonb, fact_ids bigint[]
) RETURNS bytea
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT sha256(convert_to(concat_ws('|',
    coalesce(encode(prev_hash, 'hex'), 'genesis'),
    seq::text, tenant_id::text, journey_id, journey_version::text, decision,
    extract(epoch FROM publish_at)::text,
    extract(epoch FROM known_at)::text,
    extract(epoch FROM decided_at)::text,
    findings::text,
    array_to_string(fact_ids, ',')
  ), 'UTF8'))
$$;

CREATE FUNCTION gate_decisions_chain() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  last_seq bigint;
BEGIN
  -- Serialise appends per tenant so two concurrent decisions cannot share a parent.
  -- The lock is held to COMMIT, so the next writer always sees this row.
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text, 7341));
  SELECT d.seq, d.row_hash INTO last_seq, NEW.prev_hash
    FROM gate_decisions d
   WHERE d.tenant_id = NEW.tenant_id
   ORDER BY d.seq DESC
   LIMIT 1;
  NEW.seq := coalesce(last_seq, 0) + 1;
  NEW.decided_at := clock_timestamp();
  NEW.row_hash := gate_decision_hash(NEW.prev_hash, NEW.seq, NEW.tenant_id, NEW.journey_id, NEW.journey_version,
    NEW.decision, NEW.publish_at, NEW.known_at, NEW.decided_at, NEW.findings, NEW.fact_ids);
  RETURN NEW;
END $$;

CREATE TRIGGER gate_decisions_chain BEFORE INSERT ON gate_decisions
  FOR EACH ROW EXECUTE FUNCTION gate_decisions_chain();
CREATE TRIGGER gate_decisions_no_change BEFORE UPDATE OR DELETE ON gate_decisions
  FOR EACH ROW EXECUTE FUNCTION reject_change();
CREATE TRIGGER gate_decisions_no_truncate BEFORE TRUNCATE ON gate_decisions
  FOR EACH STATEMENT EXECUTE FUNCTION reject_change();
