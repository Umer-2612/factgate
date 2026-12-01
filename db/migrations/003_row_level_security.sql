-- Tenant isolation. FORCE makes the owner obey the policies too, so a bug in a
-- migration or seed script cannot read across tenants either.

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
ALTER TABLE facts ENABLE ROW LEVEL SECURITY;
ALTER TABLE facts FORCE ROW LEVEL SECURITY;
ALTER TABLE journeys ENABLE ROW LEVEL SECURITY;
ALTER TABLE journeys FORCE ROW LEVEL SECURITY;
ALTER TABLE gate_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE gate_decisions FORCE ROW LEVEL SECURITY;

-- tenants: a tenant sees its own row. The owner can read all rows so the
-- SECURITY DEFINER key lookup below works.
CREATE POLICY tenants_self ON tenants FOR SELECT
  USING (id = current_tenant_id());
CREATE POLICY tenants_owner_read ON tenants FOR SELECT TO factgate_owner
  USING (true);
CREATE POLICY tenants_owner_write ON tenants FOR INSERT TO factgate_owner
  WITH CHECK (true);

-- facts: read your own rows plus shared regulatory rows; write only your own,
-- and the app can never write as the regulator.
CREATE POLICY facts_read ON facts FOR SELECT
  USING (tenant_id = current_tenant_id() OR tenant_id = regulator_tenant_id());
CREATE POLICY facts_app_insert ON facts FOR INSERT TO factgate_app
  WITH CHECK (tenant_id = current_tenant_id() AND tenant_id <> regulator_tenant_id());
CREATE POLICY facts_app_update ON facts FOR UPDATE TO factgate_app
  USING (tenant_id = current_tenant_id() AND tenant_id <> regulator_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());
-- The owner loads regulatory data by setting the tenant to the regulator.
CREATE POLICY facts_owner_write ON facts FOR INSERT TO factgate_owner
  WITH CHECK (tenant_id = current_tenant_id());
CREATE POLICY facts_owner_update ON facts FOR UPDATE TO factgate_owner
  USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());

CREATE POLICY journeys_tenant ON journeys FOR ALL
  USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
CREATE POLICY gate_decisions_tenant ON gate_decisions FOR ALL
  USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());

-- API key to tenant. Runs as the owner so the app never needs to read other
-- tenants' rows to authenticate a request.
CREATE FUNCTION tenant_for_api_key(key_sha256 bytea) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = factgate, pg_temp
  AS $$ SELECT id FROM tenants WHERE api_key_sha256 = key_sha256 $$;
REVOKE ALL ON FUNCTION tenant_for_api_key(bytea) FROM PUBLIC;

-- Privileges: the app role is not the owner, has no BYPASSRLS, and gets the
-- least it needs. No UPDATE or DELETE on the audit tables at all, and on facts
-- only the recorded column can be updated.
REVOKE ALL ON ALL TABLES IN SCHEMA factgate FROM PUBLIC;
GRANT USAGE ON SCHEMA factgate TO factgate_app;
GRANT SELECT ON tenants TO factgate_app;
GRANT SELECT ON facts TO factgate_app;
-- No INSERT on "recorded": the app cannot backdate when it learned something.
GRANT INSERT (tenant_id, fact_key, label, kind, unit, value_num, value_text, applies_to, source_url, valid)
  ON facts TO factgate_app;
GRANT UPDATE (recorded) ON facts TO factgate_app;
GRANT SELECT, INSERT ON journeys TO factgate_app;
GRANT SELECT, INSERT ON gate_decisions TO factgate_app;
GRANT EXECUTE ON FUNCTION tenant_for_api_key(bytea) TO factgate_app;
