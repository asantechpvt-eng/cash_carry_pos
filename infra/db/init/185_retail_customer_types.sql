-- ============================================================================
-- 185 — Retail customer types + per-customer discount % + customer group +
-- member card (Candela completion T2, owner order Nov 30, 2026: build ALL
-- Candela features except Non-payment till, Candela structure).
-- ============================================================================
-- Builds on 001–184. Assumes 005 (customers), 037 (retail_sales) and the
-- tenant_settings table (003 + Wave 1/2 columns) exist — this migration
-- does NOT recreate them.
--
-- Changes:
--
--   1. retail_customer_types — Candela "Customer Types": a tenant-managed
--      list of discount classes (e.g. "10 percent", "Wholesale club").
--      Each type carries ONE flat discount percent that applies to the
--      customer's discountable bill lines at the counter. is_default
--      marks the type new customers get when none is picked (at most one
--      default per tenant — enforced by the API, which clears the old
--      default in the same transaction; no partial unique index so a
--      bulk edit can never wedge on ordering).
--
--   2. customers gain:
--        customer_type_id — FK to the discount type above (NULL = no
--          type, no type discount). NOTE: distinct from the older
--          customer_type column (039) which is the RATE type
--          (retail/wholesale/distributor) and is untouched.
--        discount_percent — optional per-customer override of the
--          type's percent (NULL = use the type's; an explicit 0 means
--          this customer gets NO discount even if their type has one).
--        group_name — Candela Customer Group (free text; the
--          Customers page filters by it, A-05 reports outstanding
--          per group).
--        card_no — member card number (Candela G6): unique per tenant
--          among live records; scanning/typing it in the counter's
--          customer field attaches the customer.
--
--   3. retail_sales.customer_discount_paisa — the customer-% portion of
--      the sale's discount_paisa, stored separately exactly like
--      scheme_discount_paisa / loyalty_redeem_paisa (061/063) so the
--      receipt, reports and the return refund-share maths can name it.
--      The 037 identity is unchanged: total = subtotal − discount_paisa
--      (the customer portion stays folded inside discount_paisa).
--
--   4. tenant_settings.retail_customer_security_on — Candela "Security
--      On": when true, the counter's customer search lists hide names
--      (card number + phone last digits instead). Default false.
--
-- Standing rules honoured (same as 001–184):
--   * tenant_id + RLS with the hardened policy shape from 002.
--   * All money is integer paisa; percents are numeric(5,2) (0–100).
--   * New columns on customers / retail_sales / tenant_settings need
--     no new policy — the existing policies cover the whole row.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Customer types (discount classes).
-- ----------------------------------------------------------------------------
CREATE TABLE retail_customer_types (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name             text        NOT NULL,
    discount_percent numeric(5,2) NOT NULL DEFAULT 0
                     CHECK (discount_percent >= 0 AND discount_percent <= 100),
    is_default       boolean     NOT NULL DEFAULT false,
    is_active        boolean     NOT NULL DEFAULT true,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);
-- One live type per name per tenant (case-insensitive).
CREATE UNIQUE INDEX uq_retail_customer_types_tenant_name
    ON retail_customer_types (tenant_id, lower(name)) WHERE is_active = true;
CREATE INDEX idx_retail_customer_types_tenant
    ON retail_customer_types (tenant_id) WHERE is_active = true;

ALTER TABLE retail_customer_types ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_customer_types_tenant_isolation ON retail_customer_types
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON retail_customer_types TO pos_app;

-- ----------------------------------------------------------------------------
-- Customers: discount type + override percent + group + member card.
-- ----------------------------------------------------------------------------
ALTER TABLE customers
    ADD COLUMN IF NOT EXISTS customer_type_id uuid
        REFERENCES retail_customer_types (id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS discount_percent numeric(5,2)
        CHECK (discount_percent IS NULL OR (discount_percent >= 0 AND discount_percent <= 100)),
    ADD COLUMN IF NOT EXISTS group_name text,
    ADD COLUMN IF NOT EXISTS card_no text;
-- One live customer per card number per tenant (merged records keep
-- their historical card number without blocking the survivor).
CREATE UNIQUE INDEX IF NOT EXISTS uq_customers_tenant_card
    ON customers (tenant_id, card_no)
    WHERE card_no IS NOT NULL AND merged_into_id IS NULL;

-- ----------------------------------------------------------------------------
-- Sales: the customer-% portion of the combined discount.
-- ----------------------------------------------------------------------------
ALTER TABLE retail_sales
    ADD COLUMN IF NOT EXISTS customer_discount_paisa bigint NOT NULL DEFAULT 0;

-- ----------------------------------------------------------------------------
-- Security On (hide customer names in counter search lists).
-- ----------------------------------------------------------------------------
ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS retail_customer_security_on boolean NOT NULL DEFAULT false;

INSERT INTO _meta.schema_version (version, description)
VALUES (185, 'Retail customer types + per-customer discount % + customer group + member card (Candela completion T2): retail_customer_types (name, discount_percent numeric(5,2) 0-100, is_default, unique live name per tenant) RLS tenant-isolated; customers.customer_type_id FK + discount_percent override (null = type percent) + group_name + card_no (unique per tenant among live records); retail_sales.customer_discount_paisa (customer-% portion of discount_paisa, 037 identity unchanged); tenant_settings.retail_customer_security_on default false')
ON CONFLICT (version) DO NOTHING;
