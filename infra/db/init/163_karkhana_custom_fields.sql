-- ============================================================================
-- 163_karkhana_custom_fields.sql — karkhana records fully customizable
-- (Karkhana simplify, Nov 2026, owner-approved): the owner can add /
-- rename / change-the-unit of extra fields on raw materials, recipes
-- and production orders, without code. Definitions live as one JSONB
-- column on tenant_settings; per-record values live in
-- bakery_custom_values (one row per field per record, so a removed
-- definition never leaves orphan columns behind).
--
-- Shape of tenant_settings.bakery_custom_fields:
--   { "raw_material":     [{ "key": "supplier", "label": "Supplier",
--                            "type": "text" }],
--     "recipe":           [{ "key": "oven_temp", "label": "Oven temp",
--                            "type": "number", "unit": "°C" }],
--     "production_order": [] }
-- Field keys are lowercase snake_case (validated in
-- lib/bakery-custom-fields.ts); types are "text" | "number"; unit is
-- an optional free-text label shown beside number fields.
--
-- Re-runnable: IF NOT EXISTS / ON CONFLICT DO NOTHING throughout.
-- ============================================================================

ALTER TABLE tenant_settings
  ADD COLUMN IF NOT EXISTS bakery_custom_fields jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS bakery_custom_values (
    tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    record_type text NOT NULL CHECK (record_type IN ('raw_material', 'recipe', 'production_order')),
    record_id   uuid NOT NULL,
    field_key   text NOT NULL,
    value_text  text NOT NULL DEFAULT '',
    updated_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, record_type, record_id, field_key)
);

CREATE INDEX IF NOT EXISTS idx_bakery_custom_values_record
    ON bakery_custom_values (tenant_id, record_type, record_id);

ALTER TABLE bakery_custom_values ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS bakery_custom_values_tenant_isolation ON bakery_custom_values;
CREATE POLICY bakery_custom_values_tenant_isolation ON bakery_custom_values
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON bakery_custom_values TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (163, 'Karkhana custom fields: tenant_settings.bakery_custom_fields definitions + bakery_custom_values per-record values (owner can add/rename/change-unit of fields on raw materials, recipes and production orders)')
ON CONFLICT (version) DO NOTHING;
