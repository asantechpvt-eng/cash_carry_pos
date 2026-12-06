-- ============================================================================
-- 190 — Retail minor remainder (Candela completion T7, owner
-- order Nov 30, 2026: build ALL Candela features except
-- Non-payment till, Candela structure). The §1.12 sweep:
-- gift coupons (J24), Load Sales CSV flag (O2), distinct-item
-- rescan setting (D13) and the back-date rights gate (O3).
-- The batch-details (J19), credit-info (J21) and
-- discounted-items (J23) popups are read-only over existing
-- tables and need no schema.
-- ============================================================================
-- Builds on 001–189. Assumes tenants (001), retail_sales (037)
-- and tenant_settings (001) exist — this migration does NOT
-- recreate them.
--
-- Numbering note: the Nov 30 plan put coupons at 187; T1 took
-- 184 (decimal returns), T2 took 185 (customer types), T3 took
-- 186 (missed sales), T4 took 187 (counter settings), T5 took
-- 188 (SP Code) and T6 took 189 (mixed return), so the minor
-- remainder lands at 190 here. Later trains shift with it:
-- payroll = 191 (parent-approved numbering: next free wins).
--
-- retail_coupons (Candela J24 — gift coupons):
--   code — the code the cashier types/scans at the counter
--     (e.g. "EID100"). Unique per tenant case-insensitively.
--   type — 'percent' (percent of the remaining discountable
--     net) or 'flat' (a fixed paisa amount). Exactly one of
--     percent / amount_paisa is set (CHECK).
--   min_bill_paisa — the remaining discountable net (after
--     line discounts, the bill discount, schemes and the
--     customer %) must reach this before the coupon applies.
--     0 = no minimum.
--   starts_at / ends_at — the optional active window, same
--     shape as schemes ([starts_at, ends_at)).
--   usage_cap / used_count — how many bills may redeem the
--     coupon (NULL cap = unlimited). used_count is bumped
--     atomically inside the sale transaction with the cap as
--     the guard, so two counters can never overshoot it.
--   is_active — the shop's switch, independent of the window.
--
-- retail_sales +=
--   coupon_id — the redeemed coupon (NULL = none, every
--     existing row). ON DELETE SET NULL: deleting a coupon
--     never rewrites a past bill.
--   coupon_discount_paisa — the coupon's portion of
--     discount_paisa (the total identity subtotal − discount
--     is preserved; the portion is also stored on its own,
--     the customer_discount_paisa pattern from 185). 0 when
--     no coupon rode the bill.
--   imported — Load Sales CSV (Candela O2): true for a
--     historical bill loaded from a CSV file, false for every
--     counter sale. Reports can tell loaded history from
--     counter-punched bills.
--
-- tenant_settings +=
--   retail_separate_line_per_scan — Candela D13 "Distinct
--     Item": when ON, scanning an item already on the bill
--     starts a NEW line instead of growing the existing
--     line's quantity. Default FALSE (today's merge rule,
--     product+unit+salesperson identity from 188).
--   retail_cashier_backdate_enabled — Candela O3 "Allow Back
--     Date Sales": when OFF, only the owner/supervisor may
--     complete a sale dated before today; a cashier's
--     back-dated bill is refused by the server. Default TRUE
--     (today: every counter role may back-date).
--
-- No existing row changes value; no money column moves.
-- ============================================================================

CREATE TABLE retail_coupons (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    code           text        NOT NULL,
    type           text        NOT NULL CHECK (type IN ('percent', 'flat')),
    percent        numeric(5,2)
                   CHECK (percent IS NULL OR (percent > 0 AND percent <= 100)),
    amount_paisa   bigint
                   CHECK (amount_paisa IS NULL OR amount_paisa > 0),
    min_bill_paisa bigint      NOT NULL DEFAULT 0
                   CHECK (min_bill_paisa >= 0),
    starts_at      timestamptz,
    ends_at        timestamptz,
    usage_cap      integer
                   CHECK (usage_cap IS NULL OR usage_cap > 0),
    used_count     integer     NOT NULL DEFAULT 0
                   CHECK (used_count >= 0),
    is_active      boolean     NOT NULL DEFAULT true,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT ck_retail_coupons_value CHECK (
        (type = 'percent' AND percent IS NOT NULL AND amount_paisa IS NULL)
        OR (type = 'flat' AND amount_paisa IS NOT NULL AND percent IS NULL)
    ),
    CONSTRAINT ck_retail_coupons_window CHECK (
        starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at
    )
);
CREATE UNIQUE INDEX uq_retail_coupons_tenant_code
    ON retail_coupons (tenant_id, lower(btrim(code)));

ALTER TABLE retail_coupons ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_coupons_tenant_isolation ON retail_coupons
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON retail_coupons TO pos_app;

ALTER TABLE retail_sales
    ADD COLUMN IF NOT EXISTS coupon_id uuid
        REFERENCES retail_coupons (id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS coupon_discount_paisa bigint NOT NULL DEFAULT 0
        CHECK (coupon_discount_paisa >= 0),
    ADD COLUMN IF NOT EXISTS imported boolean NOT NULL DEFAULT false;

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS retail_separate_line_per_scan boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS retail_cashier_backdate_enabled boolean NOT NULL DEFAULT true;

INSERT INTO _meta.schema_version (version, description)
VALUES (190, 'Retail minor remainder (Candela completion T7): retail_coupons (code unique per tenant case-insensitive, percent/flat with exactly-one-value CHECK, min_bill_paisa, active window, usage_cap/used_count) RLS tenant-isolated (Candela J24); retail_sales += coupon_id FK SET NULL + coupon_discount_paisa (default 0) + imported (default false, Candela O2 Load Sales CSV); tenant_settings += retail_separate_line_per_scan (default false, Candela D13) + retail_cashier_backdate_enabled (default true, Candela O3). No behaviour change out of the box.')
ON CONFLICT (version) DO NOTHING;
