-- ============================================================================
-- AsanTech POS — 139: Retail Xona-parity counter (Phase 2)
-- ============================================================================
-- Builds on 001–076. Retail only; restaurant tables untouched.
--
--   1. retail_sales.payment_method gains 'jazzcash' and 'easypaisa'
--      (037 created cash/card/split; 039 added credit). The counter
--      records each tender on the sale itself, so the method column
--      is the record — JazzCash/EasyPaisa are NOT folded into 'card'.
--      'udhaar' is NOT a stored method: it is the existing 'credit'
--      method (customer required, limit enforced, 039) under its
--      counter name.
--   2. tenant_settings gains three counter-payment toggles. Card
--      DEFAULT true: it was always available on the counter before
--      Phase 2, so existing tenants keep it. JazzCash and EasyPaisa
--      DEFAULT false (new tenders — the owner switches them on in
--      Retail Settings). The sale transaction enforces the toggles
--      server-side — a disabled method is rejected with 400 even if
--      a client sends it.
--   3. retail_customer_prices — per-customer price overrides (one
--      row per customer × product × unit, unit NULL = base unit).
--      An override replaces the catalog price as the line's fallback
--      BEFORE quantity-break tiers apply, so tiers still break below
--      a customer price exactly as they do below a catalog price.
--      No second pricing engine: the sale transaction resolves
--      override → catalog → tier in that one order.
-- ============================================================================

-- 1. Widen the payment-method CHECK.
ALTER TABLE retail_sales
    DROP CONSTRAINT IF EXISTS retail_sales_payment_method_check;
ALTER TABLE retail_sales
    ADD CONSTRAINT retail_sales_payment_method_check
        CHECK (payment_method IN ('cash', 'card', 'split', 'credit', 'jazzcash', 'easypaisa'));

-- 2. Counter-payment toggles on tenant_settings (fixed-column table).
ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS retail_card_payments_enabled boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS retail_jazzcash_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS retail_easypaisa_enabled boolean NOT NULL DEFAULT false;

-- 3. Per-customer price overrides.
CREATE TABLE IF NOT EXISTS retail_customer_prices (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    customer_id uuid NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
    product_id  uuid NOT NULL REFERENCES products (id) ON DELETE CASCADE,
    unit_id     uuid REFERENCES product_units (id) ON DELETE CASCADE,
    price_paisa bigint NOT NULL CHECK (price_paisa >= 0),
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, customer_id, product_id, unit_id)
);
-- The UNIQUE above treats NULL unit_id as distinct in Postgres, so
-- one extra partial unique index pins "one base-unit price per
-- customer × product" (unit_id IS NULL rows).
CREATE UNIQUE INDEX IF NOT EXISTS idx_retail_customer_prices_base_unique
    ON retail_customer_prices (tenant_id, customer_id, product_id)
    WHERE unit_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_retail_customer_prices_customer
    ON retail_customer_prices (tenant_id, customer_id);
CREATE INDEX IF NOT EXISTS idx_retail_customer_prices_product
    ON retail_customer_prices (tenant_id, product_id);

ALTER TABLE retail_customer_prices ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS retail_customer_prices_tenant_isolation ON retail_customer_prices;
CREATE POLICY retail_customer_prices_tenant_isolation ON retail_customer_prices
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

INSERT INTO _meta.schema_version (version, description)
VALUES (139, 'Retail Xona-parity counter (Phase 2): retail_sales.payment_method gains jazzcash/easypaisa; tenant_settings gains retail_card_payments_enabled, retail_jazzcash_enabled, retail_easypaisa_enabled (Card default true, JazzCash/EasyPaisa default false); retail_customer_prices per-customer price overrides (tenant/customer/product/unit, RLS tenant-isolated)')
ON CONFLICT (version) DO NOTHING;
