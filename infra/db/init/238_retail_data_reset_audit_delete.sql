-- AsanTech POS — 238: Owner Data Reset may clear the audit log (owner Dec 14, 2026)
-- ============================================================================
-- audit_log is append-only (165: SELECT+INSERT policies + immutable
-- trigger). The owner Data Reset tick options include "Audit Log", so
-- a DELETE is allowed only inside the reset transaction, which sets
-- app.data_reset='1' locally, and only for the session tenant (RLS).
-- Every other delete/update still raises. The reset itself writes a
-- fresh audit entry afterwards, so one entry always remains.
-- ============================================================================

DROP POLICY IF EXISTS audit_log_tenant_isolation_delete ON audit_log;
CREATE POLICY audit_log_tenant_isolation_delete ON audit_log
    FOR DELETE USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'DELETE' AND current_setting('app.data_reset', true) = '1' THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'audit_log is append-only: % is not allowed', TG_OP;
END;
$$;

INSERT INTO _meta.schema_version (version, description)
VALUES (238, 'Owner Data Reset audit tick: audit_log DELETE allowed only inside reset transaction (app.data_reset=1) for session tenant; append-only otherwise (owner Dec 14)')
ON CONFLICT (version) DO NOTHING;
