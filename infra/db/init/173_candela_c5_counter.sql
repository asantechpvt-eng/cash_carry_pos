-- ============================================================================
-- AsanTech POS — 173: Candela C5 counter behaviours (audit §7 batch C5)
-- (Nov 2026)
-- ============================================================================
-- Builds on 001–172. Wires up the C1-reserved counter slots with real
-- behaviour, Candela-style:
--
--   Line return with reason: retail_sale_returns (+ items + batches)
--     records a return of individual lines of a completed sale. The
--     return number is RET-<n> per tenant (MAX()+1, same as ASM/OPEN).
--     retail_sale_return_batches records EXACTLY which sale batches
--     the returned stock came from, so a later void restores only the
--     remainder (never double-restores). The sale row itself is never
--     rewritten — only denormalized returned_* totals accumulate on
--     retail_sales, so day-close / consolidated reports can net
--     returns without joining the return tables.
--   Void reason: retail_sales.void_reason (required by the API).
--   Receipt adjustment: retail_sales.receipt_adjustment_paisa (+ note)
--     — a signed final tweak applied AFTER tax; the payable is
--     Net Gross + Adjustment + Sales Tax.
--   Receipt type / copies: retail_sales.receipt_type
--     ('primary' | 'duplicate') + receipt_copies (1–5).
--   Additional comments: retail_sales.additional_note.
--   Salesperson master: retail_salespersons (name unique per tenant,
--     case-insensitive) + retail_sales.salesperson_id FK.
--
-- MONEY MODEL:
--   * A return's per-line amount = pro-rata line net − the line's
--     share of bill discount − bill-discount share + tax share
--     (exclusive GST only; the tax share is computed from the sale's
--     stored tax, never re-derived from rates). The refund splits:
--     credit sales reverse outstanding first (credit_reversed_paisa),
--     the rest is cash refunded (refund_paisa). total = refund +
--     credit_reversed.
--   * Day-close / consolidated net a completed sale by its returned_*
--     columns (see lib/retail-day-close.ts + lib/retail-consolidated.ts).
--   * Void after a partial return reverses only the REMAINDER of the
--     credit (credit_sale amount + sale-linked adjustments) and
--     restores only the batch qty not already returned (see
--     lib/retail-sale-void.ts). A void is still once-only.
--   * receipt_adjustment_paisa is a signed tweak on the payable; the
--     server rejects |adjustment| > bill total (payable must stay >= 0).
--   * Existing rows backfill 0 / 'primary' / 1 — no money changes.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Salesperson master.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS retail_salespersons (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name        text NOT NULL CHECK (char_length(btrim(name)) > 0),
    phone       text,
    is_active   boolean NOT NULL DEFAULT true,
    created_by  uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_retail_salespersons_tenant_name
    ON retail_salespersons (tenant_id, lower(btrim(name)));
CREATE INDEX IF NOT EXISTS idx_retail_salespersons_tenant
    ON retail_salespersons (tenant_id, is_active, name);
ALTER TABLE retail_salespersons ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS retail_salespersons_tenant_isolation ON retail_salespersons;
CREATE POLICY retail_salespersons_tenant_isolation ON retail_salespersons
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Line returns: header + lines + exact batch restore record.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS retail_sale_returns (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    sale_id             uuid NOT NULL REFERENCES retail_sales (id) ON DELETE CASCADE,
    return_no           text NOT NULL,
    reason              text NOT NULL CHECK (char_length(btrim(reason)) > 0),
    total_paisa         bigint NOT NULL CHECK (total_paisa > 0),
    refund_paisa        bigint NOT NULL DEFAULT 0 CHECK (refund_paisa >= 0),
    credit_reversed_paisa bigint NOT NULL DEFAULT 0 CHECK (credit_reversed_paisa >= 0),
    gross_paisa         bigint NOT NULL DEFAULT 0 CHECK (gross_paisa >= 0),
    discount_paisa      bigint NOT NULL DEFAULT 0 CHECK (discount_paisa >= 0),
    created_by          uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at          timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT ck_retail_sale_returns_split
        CHECK (refund_paisa + credit_reversed_paisa = total_paisa)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_retail_sale_returns_tenant_no
    ON retail_sale_returns (tenant_id, return_no);
CREATE INDEX IF NOT EXISTS idx_retail_sale_returns_sale
    ON retail_sale_returns (tenant_id, sale_id, created_at DESC);
ALTER TABLE retail_sale_returns ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS retail_sale_returns_tenant_isolation ON retail_sale_returns;
CREATE POLICY retail_sale_returns_tenant_isolation ON retail_sale_returns
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS retail_sale_return_items (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    return_id       uuid NOT NULL REFERENCES retail_sale_returns (id) ON DELETE CASCADE,
    sale_item_id    uuid NOT NULL REFERENCES retail_sale_items (id) ON DELETE CASCADE,
    qty             integer NOT NULL CHECK (qty > 0),
    amount_paisa    bigint NOT NULL CHECK (amount_paisa >= 0),
    created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_retail_sale_return_items_return
    ON retail_sale_return_items (return_id);
CREATE INDEX IF NOT EXISTS idx_retail_sale_return_items_sale_item
    ON retail_sale_return_items (sale_item_id);
ALTER TABLE retail_sale_return_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS retail_sale_return_items_tenant_isolation ON retail_sale_return_items;
CREATE POLICY retail_sale_return_items_tenant_isolation ON retail_sale_return_items
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS retail_sale_return_batches (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    return_item_id  uuid NOT NULL REFERENCES retail_sale_return_items (id) ON DELETE CASCADE,
    batch_id        uuid NOT NULL REFERENCES stock_batches (id) ON DELETE CASCADE,
    qty             integer NOT NULL CHECK (qty > 0),
    created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_retail_sale_return_batches_return_item
    ON retail_sale_return_batches (return_item_id);
CREATE INDEX IF NOT EXISTS idx_retail_sale_return_batches_batch
    ON retail_sale_return_batches (batch_id);
ALTER TABLE retail_sale_return_batches ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS retail_sale_return_batches_tenant_isolation ON retail_sale_return_batches;
CREATE POLICY retail_sale_return_batches_tenant_isolation ON retail_sale_return_batches
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON
  retail_salespersons,
  retail_sale_returns, retail_sale_return_items, retail_sale_return_batches
TO pos_app;

-- ----------------------------------------------------------------------------
-- retail_sales: C5 counter fields (all backfilled neutrally).
-- ----------------------------------------------------------------------------
ALTER TABLE retail_sales
    ADD COLUMN IF NOT EXISTS salesperson_id uuid REFERENCES retail_salespersons (id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS additional_note text,
    ADD COLUMN IF NOT EXISTS receipt_adjustment_paisa bigint NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS receipt_adjustment_note text,
    ADD COLUMN IF NOT EXISTS receipt_type text NOT NULL DEFAULT 'primary'
        CHECK (receipt_type IN ('primary', 'duplicate')),
    ADD COLUMN IF NOT EXISTS receipt_copies integer NOT NULL DEFAULT 1
        CHECK (receipt_copies BETWEEN 1 AND 5),
    ADD COLUMN IF NOT EXISTS void_reason text,
    ADD COLUMN IF NOT EXISTS returned_paisa bigint NOT NULL DEFAULT 0
        CHECK (returned_paisa >= 0),
    ADD COLUMN IF NOT EXISTS returned_refund_paisa bigint NOT NULL DEFAULT 0
        CHECK (returned_refund_paisa >= 0),
    ADD COLUMN IF NOT EXISTS returned_credit_paisa bigint NOT NULL DEFAULT 0
        CHECK (returned_credit_paisa >= 0),
    ADD COLUMN IF NOT EXISTS returned_gross_paisa bigint NOT NULL DEFAULT 0
        CHECK (returned_gross_paisa >= 0),
    ADD COLUMN IF NOT EXISTS returned_discount_paisa bigint NOT NULL DEFAULT 0
        CHECK (returned_discount_paisa >= 0);
CREATE INDEX IF NOT EXISTS idx_retail_sales_salesperson
    ON retail_sales (tenant_id, salesperson_id);

INSERT INTO _meta.schema_version (version, description)
VALUES (173, 'Candela C5 counter behaviours: retail_salespersons (salesperson master, unique name per tenant); retail_sale_returns + retail_sale_return_items + retail_sale_return_batches (line return with reason, exact batch restore record); retail_sales gains salesperson_id, additional_note, receipt_adjustment_paisa + receipt_adjustment_note, receipt_type, receipt_copies, void_reason, returned_paisa / returned_refund_paisa / returned_credit_paisa / returned_gross_paisa / returned_discount_paisa — all RLS tenant-isolated')
ON CONFLICT (version) DO NOTHING;
