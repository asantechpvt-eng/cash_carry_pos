-- ============================================================================
-- AsanTech POS — 201: Payroll record-only employees + owner-defined
-- custom employee fields (owner order Dec 8, 2026)
-- ============================================================================
-- 1) RECORD-ONLY EMPLOYEES need NO schema change: users.email and
--    users.role_id are already nullable, login credentials live in the
--    separate user_credentials table (a user with no row there can never
--    log in — api/auth/login refuses when password_hash is missing), and
--    employee_profiles hangs off users.id. A record-only staff member is
--    a users row with email NULL, role_id NULL, is_active false and NO
--    credentials row; the app marks it record-only by the signature
--    (email IS NULL AND role_id IS NULL) and hides it from the Users
--    screen. Payroll (attendance, sheets, advances) keys off user_id,
--    so a record-only member works there exactly like a login member.
-- 2) CUSTOM FIELDS let the owner add his own fields to the employee
--    form (label + type: text / number / date / select with options).
--    Definitions live in employee_custom_fields (per tenant); values in
--    employee_custom_field_values (one row per employee per field).
-- ============================================================================

CREATE TABLE IF NOT EXISTS employee_custom_fields (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    label      text NOT NULL CHECK (char_length(btrim(label)) BETWEEN 1 AND 60),
    field_type text NOT NULL CHECK (field_type IN ('text', 'number', 'date', 'select')),
    options    jsonb NOT NULL DEFAULT '[]'::jsonb,
    sort_order integer NOT NULL DEFAULT 0,
    is_active  boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, label)
);
CREATE INDEX IF NOT EXISTS idx_employee_custom_fields_tenant
    ON employee_custom_fields (tenant_id, sort_order, label);

CREATE TABLE IF NOT EXISTS employee_custom_field_values (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    field_id   uuid NOT NULL REFERENCES employee_custom_fields (id) ON DELETE CASCADE,
    value_text text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, user_id, field_id)
);
CREATE INDEX IF NOT EXISTS idx_employee_custom_field_values_user
    ON employee_custom_field_values (tenant_id, user_id);

ALTER TABLE employee_custom_fields ENABLE ROW LEVEL SECURITY;
CREATE POLICY employee_custom_fields_tenant_isolation ON employee_custom_fields
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE employee_custom_field_values ENABLE ROW LEVEL SECURITY;
CREATE POLICY employee_custom_field_values_tenant_isolation ON employee_custom_field_values
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON
  employee_custom_fields, employee_custom_field_values
TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (201, 'Payroll record-only employees (owner Dec 8 2026): no schema change needed — a record-only member is a users row with email NULL, role_id NULL, is_active false and no user_credentials row, so login is impossible; payroll keys off user_id so attendance and sheets work unchanged. Plus owner-defined custom employee fields: employee_custom_fields (label + text/number/date/select + options) and employee_custom_field_values, so the owner can add his own fields to the employee form himself.')
ON CONFLICT (version) DO NOTHING;
