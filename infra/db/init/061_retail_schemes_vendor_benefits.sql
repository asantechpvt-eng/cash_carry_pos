-- ============================================================================
-- AsanTech POS — 061: Retail schemes/promotions + vendor scheme tracking
-- (Wave 2, b4)
-- ============================================================================
-- Tenant schemes (retail_schemes): a named promotion with a type and a
-- jsonb config, an optional active window (starts_at / ends_at) and an
-- is_active switch. Types:
--   buy_x_get_y  — config { productId?, unitId?, buyQty, getQty }:
--                  buy X of a product (or of one unit of it), get Y
--                  free of the same product/unit.
--   bundle       — config { lines: [{ productId, qty }], discountPaisa?
--                  | discountPercent? }: a complete set of the lines
--                  earns the bundle discount.
--   percent_off  — config { productId? | category?, percent }: percent
--                  off matching lines.
--   flat_off     — config { productId? | category?, amountPaisa }:
--                  flat paisa off each matching line (capped at the
--                  line total).
-- Evaluation is pure (lib/retail-schemes.ts): the best single scheme
-- per line wins — schemes never stack on one line. The sale store
-- re-runs the same evaluation server-side inside the sale transaction;
-- client figures are never trusted.
--
-- retail_sale_schemes records what a completed sale actually used:
-- one row per scheme application, with the scheme name snapshotted
-- and the discount paisa it contributed (free units from buy_x_get_y
-- land as zero-price sale lines; their value is recorded here as the
-- discount paisa for reporting).
--
-- retail_grn_vendor_benefits is the vendor-scheme tracking layer on
-- GRNs: a per-GRN (optionally per-line description) record of a free
-- quantity, a discount, or a rebate due from the supplier. Recording
-- only — it never moves stock; free quantities enter stock as normal
-- GRN lines with 0 cost when the user adds them.
--
-- Setting: tenant_settings.retail_schemes_enabled (default true,
-- inert when the tenant has no schemes).
-- ============================================================================

CREATE TABLE retail_schemes (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name       text        NOT NULL,
    type       text        NOT NULL
               CHECK (type IN ('buy_x_get_y', 'bundle', 'percent_off', 'flat_off')),
    config     jsonb       NOT NULL DEFAULT '{}'::jsonb,
    starts_at  timestamptz,
    ends_at    timestamptz,
    is_active  boolean     NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at)
);
CREATE INDEX idx_retail_schemes_tenant ON retail_schemes (tenant_id);
CREATE INDEX idx_retail_schemes_tenant_active ON retail_schemes (tenant_id, is_active);

ALTER TABLE retail_schemes ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_schemes_tenant_isolation ON retail_schemes
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE retail_sale_schemes (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    sale_id        uuid        NOT NULL REFERENCES retail_sales (id) ON DELETE CASCADE,
    scheme_id      uuid        REFERENCES retail_schemes (id) ON DELETE SET NULL,
    scheme_name    text        NOT NULL,
    discount_paisa bigint      NOT NULL DEFAULT 0 CHECK (discount_paisa >= 0),
    created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_retail_sale_schemes_tenant ON retail_sale_schemes (tenant_id);
CREATE INDEX idx_retail_sale_schemes_sale ON retail_sale_schemes (sale_id);
CREATE INDEX idx_retail_sale_schemes_scheme ON retail_sale_schemes (scheme_id) WHERE scheme_id IS NOT NULL;

ALTER TABLE retail_sale_schemes ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_sale_schemes_tenant_isolation ON retail_sale_schemes
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE retail_grn_vendor_benefits (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid          NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    grn_id        uuid          NOT NULL REFERENCES retail_grns (id) ON DELETE CASCADE,
    supplier_name text          NOT NULL DEFAULT '',
    benefit_type  text          NOT NULL
                  CHECK (benefit_type IN ('free_qty', 'discount', 'rebate_due')),
    description   text          NOT NULL DEFAULT '',
    amount_paisa  bigint        NOT NULL DEFAULT 0 CHECK (amount_paisa >= 0),
    qty           numeric(14,3) CHECK (qty IS NULL OR qty >= 0),
    created_by    uuid          REFERENCES users (id) ON DELETE SET NULL,
    created_at    timestamptz   NOT NULL DEFAULT now()
);
CREATE INDEX idx_retail_grn_vendor_benefits_tenant ON retail_grn_vendor_benefits (tenant_id);
CREATE INDEX idx_retail_grn_vendor_benefits_grn ON retail_grn_vendor_benefits (grn_id);
CREATE INDEX idx_retail_grn_vendor_benefits_supplier ON retail_grn_vendor_benefits (tenant_id, supplier_name);

ALTER TABLE retail_grn_vendor_benefits ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_grn_vendor_benefits_tenant_isolation ON retail_grn_vendor_benefits
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS retail_schemes_enabled boolean NOT NULL DEFAULT true;

GRANT SELECT, INSERT, UPDATE, DELETE ON retail_schemes TO pos_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON retail_sale_schemes TO pos_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON retail_grn_vendor_benefits TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (61, 'Retail schemes + vendor benefits (Wave 2 b4): retail_schemes (buy_x_get_y/bundle/percent_off/flat_off, config jsonb, optional active window) + retail_sale_schemes usage record + retail_grn_vendor_benefits tracking (free_qty/discount/rebate_due) + tenant_settings.retail_schemes_enabled default true (inert without schemes)')
ON CONFLICT (version) DO NOTHING;
