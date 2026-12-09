-- ============================================================================
-- AsanTech POS — 212: Own sticker templates (owner Dec 9, 2026 —
-- "Or khud sticker bnany ka option b ho": make your OWN sticker,
-- save it as a named template, reuse it). One row per saved
-- template per tenant; the design (size, layout, fields, order,
-- font scale, bold, custom text) rides in jsonb so the designer
-- can grow without a migration per field. Built-in templates stay
-- in code (lib/retail-label-templates.ts) — this table only holds
-- the shop's own designs.
-- ============================================================================

CREATE TABLE IF NOT EXISTS retail_label_templates (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name        text NOT NULL,
    design      jsonb NOT NULL,
    created_by  uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_retail_label_templates_tenant
    ON retail_label_templates (tenant_id, created_at);

ALTER TABLE retail_label_templates ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS retail_label_templates_tenant_isolation ON retail_label_templates;
CREATE POLICY retail_label_templates_tenant_isolation ON retail_label_templates
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON retail_label_templates TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (212, 'Own sticker templates (owner Dec 9): retail_label_templates (tenant, name, design jsonb) — custom sticker designer saves named reusable templates beside the built-in catalog.')
ON CONFLICT (version) DO NOTHING;
