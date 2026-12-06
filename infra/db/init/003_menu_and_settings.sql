-- ============================================================================
-- AsanTech POS — 003: Menu & Settings (Phase 1, modules M2 + M3)
-- ============================================================================
-- Builds on 001/002. Adds everything the POS till (Phase 2) will consume:
--
--   Settings (M2):  tax_profiles, payment_methods, service_charges,
--                   tenant_settings (currency/rounding/receipt),
--                   floors, dining_tables, branches.opening_hours
--   Menu (M3):      menu_categories (parent_id = sub-categories),
--                   menu_items, item_variants,
--                   addon_groups + item_addons + item_addon_groups,
--                   discount_rules + discount_reasons,
--                   deals + deal_items
--
-- Standing rules honoured (Blueprint §3, same as 001/002):
--   * Every tenant-owned table carries tenant_id + RLS with the hardened
--     policy shape from 002:
--       tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
--     (unset context => NULL => zero rows, never an error, never a leak).
--   * All money is integer paisa. Percentages are numeric(6,3) — never
--     float — and are configuration only; totals are computed by
--     packages/billing in Phase 2, never stored from a screen.
--   * pos_app gets plain CRUD grants; RLS does the isolation.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- M2 — Settings
-- ----------------------------------------------------------------------------

-- Tax profiles (GST 18%, PRA 16%, ...). Exactly one default per tenant is
-- enforced by the partial unique index; items may override per item.
CREATE TABLE tax_profiles (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name         text        NOT NULL,
    rate_percent numeric(6,3) NOT NULL CHECK (rate_percent >= 0 AND rate_percent <= 100),
    is_default   boolean     NOT NULL DEFAULT false,
    is_active    boolean     NOT NULL DEFAULT true,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, name)
);
CREATE INDEX idx_tax_profiles_tenant ON tax_profiles (tenant_id);
CREATE UNIQUE INDEX uq_tax_profiles_one_default
    ON tax_profiles (tenant_id) WHERE is_default;

ALTER TABLE tax_profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY tax_profiles_tenant_isolation ON tax_profiles
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Tenant-configurable payment methods (Cash, Card, JazzCash, ...).
CREATE TABLE payment_methods (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name       text        NOT NULL,
    type       text        NOT NULL DEFAULT 'other'
               CHECK (type IN ('cash', 'card', 'wallet', 'bank', 'other')),
    is_active  boolean     NOT NULL DEFAULT true,
    sort_order integer     NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, name)
);
CREATE INDEX idx_payment_methods_tenant ON payment_methods (tenant_id);

ALTER TABLE payment_methods ENABLE ROW LEVEL SECURITY;
CREATE POLICY payment_methods_tenant_isolation ON payment_methods
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Service charges: percent of bill OR a fixed paisa amount, per order type.
-- The charge NAME configured here is the only name used on till/receipt
-- (billing rule 3 — names can never diverge between screens).
CREATE TABLE service_charges (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name          text        NOT NULL,
    charge_type   text        NOT NULL CHECK (charge_type IN ('percent', 'fixed')),
    value_percent numeric(6,3) CHECK (value_percent >= 0 AND value_percent <= 100),
    value_paisa   integer     CHECK (value_paisa >= 0),
    applies_to    text        NOT NULL DEFAULT 'all'
                  CHECK (applies_to IN ('all', 'dine_in', 'takeaway', 'delivery')),
    is_active     boolean     NOT NULL DEFAULT true,
    sort_order    integer     NOT NULL DEFAULT 0,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, name),
    CHECK ((charge_type = 'percent' AND value_percent IS NOT NULL AND value_paisa IS NULL)
        OR (charge_type = 'fixed'   AND value_paisa   IS NOT NULL AND value_percent IS NULL))
);
CREATE INDEX idx_service_charges_tenant ON service_charges (tenant_id);

ALTER TABLE service_charges ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_charges_tenant_isolation ON service_charges
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- One settings row per tenant: currency, rounding, receipt design.
CREATE TABLE tenant_settings (
    tenant_id                 uuid PRIMARY KEY REFERENCES tenants (id) ON DELETE CASCADE,
    currency_code             text        NOT NULL DEFAULT 'PKR',
    currency_symbol           text        NOT NULL DEFAULT 'Rs',
    rounding_rule             text        NOT NULL DEFAULT 'none'
                              CHECK (rounding_rule IN ('none', 'nearest_rupee', 'nearest_5', 'nearest_10')),
    receipt_header            text,
    receipt_footer            text,
    receipt_show_tax_breakdown boolean    NOT NULL DEFAULT true,
    receipt_show_qr           boolean     NOT NULL DEFAULT false,
    receipt_paper_width_mm    integer     NOT NULL DEFAULT 80 CHECK (receipt_paper_width_mm IN (58, 80)),
    created_at                timestamptz NOT NULL DEFAULT now(),
    updated_at                timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE tenant_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_settings_tenant_isolation ON tenant_settings
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Branch opening hours (M2: branches have zones + hours; zones = floors).
ALTER TABLE branches ADD COLUMN IF NOT EXISTS opening_hours jsonb NOT NULL DEFAULT '{}'::jsonb;

-- Floors / zones inside a branch (Ground Floor, Rooftop, Family Hall...).
CREATE TABLE floors (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id  uuid        NOT NULL REFERENCES branches (id) ON DELETE CASCADE,
    name       text        NOT NULL,
    is_active  boolean     NOT NULL DEFAULT true,
    sort_order integer     NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, branch_id, name)
);
CREATE INDEX idx_floors_tenant_branch ON floors (tenant_id, branch_id);

ALTER TABLE floors ENABLE ROW LEVEL SECURITY;
CREATE POLICY floors_tenant_isolation ON floors
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Tables on a floor (floor optional: a small branch may skip floors).
CREATE TABLE dining_tables (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id  uuid        NOT NULL REFERENCES branches (id) ON DELETE CASCADE,
    floor_id   uuid        REFERENCES floors (id) ON DELETE SET NULL,
    name       text        NOT NULL,
    seats      integer     NOT NULL DEFAULT 4 CHECK (seats > 0),
    is_active  boolean     NOT NULL DEFAULT true,
    sort_order integer     NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, branch_id, name)
);
CREATE INDEX idx_dining_tables_tenant_branch ON dining_tables (tenant_id, branch_id);
CREATE INDEX idx_dining_tables_floor ON dining_tables (floor_id);

ALTER TABLE dining_tables ENABLE ROW LEVEL SECURITY;
CREATE POLICY dining_tables_tenant_isolation ON dining_tables
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- M3 — Menu engine
-- ----------------------------------------------------------------------------

-- Categories with optional parent (sub-categories). Soft hierarchy only —
-- items point at exactly one category.
CREATE TABLE menu_categories (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    parent_id  uuid        REFERENCES menu_categories (id) ON DELETE SET NULL,
    name       text        NOT NULL,
    is_active  boolean     NOT NULL DEFAULT true,
    sort_order integer     NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_menu_categories_tenant ON menu_categories (tenant_id);
CREATE INDEX idx_menu_categories_parent ON menu_categories (parent_id);
-- Case-insensitive name lookup per (tenant, parent) — CSV import idempotency.
CREATE UNIQUE INDEX uq_menu_categories_tenant_parent_name
    ON menu_categories (tenant_id, (COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid)), (lower(name)));

ALTER TABLE menu_categories ENABLE ROW LEVEL SECURITY;
CREATE POLICY menu_categories_tenant_isolation ON menu_categories
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Menu items. price_paisa is THE base price (integer paisa, never float).
CREATE TABLE menu_items (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    category_id    uuid        REFERENCES menu_categories (id) ON DELETE SET NULL,
    name           text        NOT NULL,
    description    text,
    sku            text,
    price_paisa    integer     NOT NULL CHECK (price_paisa >= 0),
    tax_profile_id uuid        REFERENCES tax_profiles (id) ON DELETE SET NULL,
    is_available   boolean     NOT NULL DEFAULT true,
    sort_order     integer     NOT NULL DEFAULT 0,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_menu_items_tenant ON menu_items (tenant_id);
CREATE INDEX idx_menu_items_category ON menu_items (category_id);
CREATE UNIQUE INDEX uq_menu_items_tenant_sku
    ON menu_items (tenant_id, sku) WHERE sku IS NOT NULL;
-- Case-insensitive name lookup per category — CSV import idempotency.
CREATE INDEX idx_menu_items_tenant_cat_name
    ON menu_items (tenant_id, category_id, (lower(name)));

ALTER TABLE menu_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY menu_items_tenant_isolation ON menu_items
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Variants (Small/Medium/Large...). Price model: price_paisa, when set, is
-- the variant's absolute price; otherwise the till uses base + delta.
CREATE TABLE item_variants (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    item_id           uuid        NOT NULL REFERENCES menu_items (id) ON DELETE CASCADE,
    name              text        NOT NULL,
    price_paisa       integer     CHECK (price_paisa >= 0),
    price_delta_paisa integer     NOT NULL DEFAULT 0,
    sort_order        integer     NOT NULL DEFAULT 0,
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, item_id, name)
);
CREATE INDEX idx_item_variants_item ON item_variants (item_id);

ALTER TABLE item_variants ENABLE ROW LEVEL SECURITY;
CREATE POLICY item_variants_tenant_isolation ON item_variants
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Addon groups are tenant-level and reusable (Extra Toppings, Sauces...);
-- item_addon_groups attaches a group to the items it applies to.
CREATE TABLE addon_groups (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name       text        NOT NULL,
    min_select integer     NOT NULL DEFAULT 0 CHECK (min_select >= 0),
    max_select integer     NOT NULL DEFAULT 1 CHECK (max_select >= 1),
    sort_order integer     NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, name),
    CHECK (min_select <= max_select)
);
CREATE INDEX idx_addon_groups_tenant ON addon_groups (tenant_id);

ALTER TABLE addon_groups ENABLE ROW LEVEL SECURITY;
CREATE POLICY addon_groups_tenant_isolation ON addon_groups
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE item_addons (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    group_id    uuid        NOT NULL REFERENCES addon_groups (id) ON DELETE CASCADE,
    name        text        NOT NULL,
    price_paisa integer     NOT NULL DEFAULT 0 CHECK (price_paisa >= 0),
    is_active   boolean     NOT NULL DEFAULT true,
    sort_order  integer     NOT NULL DEFAULT 0,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, group_id, name)
);
CREATE INDEX idx_item_addons_group ON item_addons (group_id);

ALTER TABLE item_addons ENABLE ROW LEVEL SECURITY;
CREATE POLICY item_addons_tenant_isolation ON item_addons
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE item_addon_groups (
    tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    item_id    uuid        NOT NULL REFERENCES menu_items (id) ON DELETE CASCADE,
    group_id   uuid        NOT NULL REFERENCES addon_groups (id) ON DELETE CASCADE,
    sort_order integer     NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, item_id, group_id)
);
CREATE INDEX idx_item_addon_groups_item ON item_addon_groups (item_id);

ALTER TABLE item_addon_groups ENABLE ROW LEVEL SECURITY;
CREATE POLICY item_addon_groups_tenant_isolation ON item_addon_groups
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Discount reasons (Staff Meal, Loyalty, Damaged, ...) — picked at the till
-- so every discount on a report carries its reason (competitor failure:
-- discounts with no traceable reason).
CREATE TABLE discount_reasons (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name       text        NOT NULL,
    is_active  boolean     NOT NULL DEFAULT true,
    sort_order integer     NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, name)
);
CREATE INDEX idx_discount_reasons_tenant ON discount_reasons (tenant_id);

ALTER TABLE discount_reasons ENABLE ROW LEVEL SECURITY;
CREATE POLICY discount_reasons_tenant_isolation ON discount_reasons
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Discount rules. The billing engine evaluates min-bill/cap/validity BEFORE
-- approval is requested and reports a plain reason when a rule cannot
-- apply (billing rule 4 — discounts never fail silently).
CREATE TABLE discount_rules (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name              text        NOT NULL,
    discount_type     text        NOT NULL CHECK (discount_type IN ('percent', 'fixed')),
    value_percent     numeric(6,3) CHECK (value_percent > 0 AND value_percent <= 100),
    value_paisa       integer     CHECK (value_paisa > 0),
    min_bill_paisa    integer     NOT NULL DEFAULT 0 CHECK (min_bill_paisa >= 0),
    cap_paisa         integer     CHECK (cap_paisa > 0),
    requires_approval boolean     NOT NULL DEFAULT false,
    reason_id         uuid        REFERENCES discount_reasons (id) ON DELETE SET NULL,
    valid_from        timestamptz,
    valid_to          timestamptz,
    is_active         boolean     NOT NULL DEFAULT true,
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, name),
    CHECK ((discount_type = 'percent' AND value_percent IS NOT NULL AND value_paisa IS NULL)
        OR (discount_type = 'fixed'   AND value_paisa   IS NOT NULL AND value_percent IS NULL)),
    CHECK (valid_from IS NULL OR valid_to IS NULL OR valid_to > valid_from)
);
CREATE INDEX idx_discount_rules_tenant ON discount_rules (tenant_id);

ALTER TABLE discount_rules ENABLE ROW LEVEL SECURITY;
CREATE POLICY discount_rules_tenant_isolation ON discount_rules
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Deals (meal deals): one fixed price for a bundle defined by deal_items.
-- valid_days uses Postgres day-of-week numbering: 0 = Sunday .. 6 = Saturday.
-- NULL window/days = always valid.
CREATE TABLE deals (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name        text        NOT NULL,
    description text,
    price_paisa integer     NOT NULL CHECK (price_paisa >= 0),
    valid_from  timestamptz,
    valid_to    timestamptz,
    valid_days  smallint[]  CHECK (valid_days IS NULL OR valid_days <@ ARRAY[0,1,2,3,4,5,6]::smallint[]),
    is_active   boolean     NOT NULL DEFAULT true,
    sort_order  integer     NOT NULL DEFAULT 0,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, name),
    CHECK (valid_from IS NULL OR valid_to IS NULL OR valid_to > valid_from)
);
CREATE INDEX idx_deals_tenant ON deals (tenant_id);

ALTER TABLE deals ENABLE ROW LEVEL SECURITY;
CREATE POLICY deals_tenant_isolation ON deals
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE deal_items (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    deal_id    uuid        NOT NULL REFERENCES deals (id) ON DELETE CASCADE,
    item_id    uuid        NOT NULL REFERENCES menu_items (id) ON DELETE CASCADE,
    qty        integer     NOT NULL DEFAULT 1 CHECK (qty > 0),
    slot_label text,  -- e.g. 'Main', 'Side', 'Drink' — named choice groups
    sort_order integer     NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_deal_items_deal ON deal_items (deal_id);

ALTER TABLE deal_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY deal_items_tenant_isolation ON deal_items
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Grants — pos_app CRUD on all Phase 1 tables (RLS still applies).
-- ----------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON
  tax_profiles, payment_methods, service_charges, tenant_settings,
  floors, dining_tables,
  menu_categories, menu_items, item_variants,
  addon_groups, item_addons, item_addon_groups,
  discount_reasons, discount_rules, deals, deal_items
TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (3, 'Phase 1: menu engine (M3) + branches/tables/settings (M2)')
ON CONFLICT (version) DO NOTHING;
