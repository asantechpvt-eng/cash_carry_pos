-- ============================================================================
-- AsanTech POS — 081: Demand templates + re-demand shortfall link (Train 44,
-- gap G11)
-- ============================================================================
-- Builds on 080 (schema v80 — Train 43's count section scope; the number
-- was verified free on this line, whose init dir tops at 079, and 080 is
-- Train 43's). Two halves, both from the owner's premium-inventory
-- design (G11):
--
--   (a) DEMAND TEMPLATES — a section's standing order ("the weekly BBQ
--       order") saved once and re-applied in one tap. Two small tables
--       in exactly the stock_demands shape:
--
--         demand_templates       — tenant + section + name + creator.
--           A template belongs to ONE section (it is that section's
--           standing order); the name is unique per section
--           (case-insensitive) so the picker never shows two
--           "Weekly order"s for the same section.
--         demand_template_lines  — ingredient + usual qty (base
--           units, same numeric(14,3) scale as demand lines) +
--           urgency. One row per ingredient per template, like
--           demand lines. NO money columns — a template is
--           quantities only, and the demand it prefills is priced
--           by the normal flow when it is received.
--
--       Applying a template writes NO demand by itself: it prefills
--       the New Demand form, quantities stay editable, and the
--       demand is created through the existing POST
--       /api/inventory/demands path — one writer, one audit shape,
--       one notification. Deleting a template deletes only the
--       template (lines cascade); demands already raised from it
--       are untouched.
--
--   (b) RE-DEMAND SHORTFALL LINK — stock_demands.source_demand_id:
--       when a RECEIVED demand was only partly received, one tap
--       raises a fresh demand for exactly the missing quantities
--       (final approved qty − received qty, per line). The new
--       demand points back at the original here, so the book can
--       show "re-demand of the 12 Oct demand" and the server can
--       refuse a second live follow-up for the same shortfall (a
--       follow-up that is pending / approved / received blocks
--       another; a REJECTED follow-up does not — nothing was
--       bought for it). NULL on every ordinary demand; the
--       original demand row is never modified by a re-demand.
--
-- Tenant-scoped + hardened RLS exactly like 069; pos_app already
-- holds its grants pattern. No existing column changes meaning.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- (a) Demand templates
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS demand_templates (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    section_id uuid        NOT NULL REFERENCES inventory_sections (id) ON DELETE CASCADE,
    name       text        NOT NULL,
    created_by uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_demand_templates_section_name
    ON demand_templates (tenant_id, section_id, lower(name));
CREATE INDEX IF NOT EXISTS idx_demand_templates_tenant_section
    ON demand_templates (tenant_id, section_id, name);

ALTER TABLE demand_templates ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS demand_templates_tenant_isolation ON demand_templates;
CREATE POLICY demand_templates_tenant_isolation ON demand_templates
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS demand_template_lines (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    template_id   uuid        NOT NULL REFERENCES demand_templates (id) ON DELETE CASCADE,
    ingredient_id uuid        NOT NULL REFERENCES ingredients (id) ON DELETE CASCADE,
    qty           numeric(14,3) NOT NULL CHECK (qty > 0),
    urgency       text        NOT NULL DEFAULT 'normal'
                  CHECK (urgency IN ('normal', 'running_low', 'finished')),
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_demand_template_lines_template_ingredient
    ON demand_template_lines (template_id, ingredient_id);
CREATE INDEX IF NOT EXISTS idx_demand_template_lines_tenant_template
    ON demand_template_lines (tenant_id, template_id);

ALTER TABLE demand_template_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS demand_template_lines_tenant_isolation ON demand_template_lines;
CREATE POLICY demand_template_lines_tenant_isolation ON demand_template_lines
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON
    demand_templates, demand_template_lines
    TO pos_app;

-- ----------------------------------------------------------------------------
-- (b) Re-demand shortfall link on the demand header
-- ----------------------------------------------------------------------------
ALTER TABLE stock_demands
    ADD COLUMN IF NOT EXISTS source_demand_id uuid NULL
    REFERENCES stock_demands (id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_stock_demands_source
    ON stock_demands (tenant_id, source_demand_id)
    WHERE source_demand_id IS NOT NULL;

INSERT INTO _meta.schema_version (version, description)
VALUES (81, 'Demand templates + re-demand shortfall (Train 44, gap G11): demand_templates + demand_template_lines (a section''s standing order — name unique per section, lines carry ingredient + usual qty in base units + urgency, NO money columns; applying one prefills the New Demand form and creates through the existing demand path) and stock_demands.source_demand_id (a re-demand of a partly received demand points at its original; the original is never modified; a pending/approved/received follow-up blocks a second re-demand of the same shortfall, a rejected one does not)')
ON CONFLICT (version) DO NOTHING;
