-- ============================================================================
-- AsanTech POS — 027: Invoice Studio (receipt branding, paper widths,
-- amount-in-words, per-day token numbers, menu QR on the receipt)
-- ============================================================================
-- Builds on 001–026 (024 till panel / 025 reservations / 026 promotions
-- precede it in the merge queue; this migration LANDS AS 027 — confirmed
-- at finisher merge time, schema v26 → v27).
--
--   * token_counters — the per (tenant, branch, trading day) TOKEN
--     sequence, allocated by the same atomic upsert that backs
--     order_counters (004). A token is the counter-pickup number
--     ("TOKEN NO. 42"): it counts the branch's orders for the trading
--     day and resets at the 04:00 Asia/Karachi boundary, exactly like
--     order_number — but it is its OWN sequence so the two can never
--     drift into each other's meaning.
--
--   * orders.token_no — the token an order was given at creation.
--     NULL on every pre-027 order (no backfill: a token printed for a
--     day that has already closed would be a lie), and the receipt /
--     KDS / board simply omit the token line when it is NULL.
--
--   * tenant_settings receipt-studio columns — branding for the
--     customer receipt. EVERY new element defaults to the CURRENT
--     production receipt: no logo, paper '80', and the amount-in-words
--     / menu-QR / token lines all OFF. A tenant opts in per element;
--     nothing about any existing receipt changes by this migration.
--     receipt_paper is the customer receipt's paper ('58' | '80' |
--     '112' | 'a4'); the legacy receipt_paper_width_mm keeps its job
--     for the 80mm-class slips (KOT / pre-bill / session) and seeds
--     receipt_paper's backfill below — kitchen hardware reality does
--     not follow the customer paper choice.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Token counters — one row per tenant+branch+trading day (mirrors
-- order_counters in 004, including the isolation policy shape).
-- ----------------------------------------------------------------------------
CREATE TABLE token_counters (
    tenant_id   uuid    NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id   uuid    NOT NULL REFERENCES branches (id) ON DELETE CASCADE,
    trading_day date    NOT NULL,
    last_number integer NOT NULL DEFAULT 0 CHECK (last_number >= 0),
    PRIMARY KEY (tenant_id, branch_id, trading_day)
);

ALTER TABLE token_counters ENABLE ROW LEVEL SECURITY;
CREATE POLICY token_counters_tenant_isolation ON token_counters
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- The token on the order itself.
-- ----------------------------------------------------------------------------
ALTER TABLE orders
    ADD COLUMN token_no integer CHECK (token_no IS NULL OR token_no >= 1);

-- ----------------------------------------------------------------------------
-- Receipt studio settings.
-- ----------------------------------------------------------------------------
ALTER TABLE tenant_settings
    ADD COLUMN receipt_paper text NOT NULL DEFAULT '80'
        CHECK (receipt_paper IN ('58', '80', '112', 'a4')),
    ADD COLUMN receipt_logo_url text,
    ADD COLUMN receipt_logo_width_px integer NOT NULL DEFAULT 120
        CHECK (receipt_logo_width_px BETWEEN 60 AND 200),
    ADD COLUMN receipt_logo_align text NOT NULL DEFAULT 'center'
        CHECK (receipt_logo_align IN ('left', 'center', 'right')),
    ADD COLUMN receipt_logo_border boolean NOT NULL DEFAULT false,
    ADD COLUMN receipt_show_amount_words boolean NOT NULL DEFAULT false,
    ADD COLUMN receipt_show_menu_qr boolean NOT NULL DEFAULT false,
    ADD COLUMN receipt_show_token boolean NOT NULL DEFAULT false;

-- Backfill: a tenant already printing on 58mm keeps 58mm receipts.
UPDATE tenant_settings
   SET receipt_paper = '58'
 WHERE receipt_paper_width_mm = 58;

-- ----------------------------------------------------------------------------
-- Grants — pos_app CRUD on the new table (RLS still applies). The new
-- tenant_settings / orders columns ride the existing table grants.
-- ----------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON token_counters TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (27, 'Invoice Studio: token_counters + orders.token_no (per-branch per-trading-day pickup token); tenant_settings receipt studio — receipt_paper (58/80/112/a4, backfilled from receipt_paper_width_mm), receipt logo (url/width/align/border), show amount-in-words / menu-QR / token toggles, all defaulting to the pre-027 receipt')
ON CONFLICT (version) DO NOTHING;
