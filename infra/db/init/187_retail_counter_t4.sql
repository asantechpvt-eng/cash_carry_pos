-- ============================================================================
-- 187 — Retail counter T4 settings (Candela completion T4, owner
-- order Nov 30, 2026: build ALL Candela features except
-- Non-payment till, Candela structure). Candela D5 (per-user
-- price-edit right), O5 (negative-stock warning), O1 (auto
-- invoice holding on New), I2 (default salesperson per shop).
-- ============================================================================
-- Builds on 001–186. Assumes tenant_settings (001), stock_batches
-- (036) and retail_salespersons (173) exist — this migration does
-- NOT recreate them.
--
-- Numbering note: the Nov 30 plan put SP Code at 186 and missed
-- sales in 187; T1 took 184 (decimal returns), T2 took 185
-- (customer types) and T3 took 186 (missed sales), so these T4
-- settings land at 187 here and SP Code shifts to 188
-- (parent-approved numbering: next free wins).
--
-- tenant_settings +=
--   retail_cashier_price_edit_enabled — Candela D5: may a cashier
--     edit a line rate at the counter? Default TRUE (today's
--     behaviour: the product's Allow Price Change flag is the
--     only gate). Owner/supervisor are never gated by this.
--   retail_negative_stock_mode — Candela O5: 'block' (default,
--     today: the sale store refuses with Insufficient stock),
--     'warn' (counter confirms, server demands the confirmation
--     flag and records it), 'allow' (sale proceeds silently).
--   retail_auto_hold_on_new_enabled — Candela O1: starting a New
--     Bill with lines on it holds the current bill first.
--     Default FALSE (today: Clear discards).
--   retail_default_salesperson_id — Candela I2: the salesperson
--     the counter picker pre-selects on open + new bill. NULL =
--     none (today's "—").
--
-- stock_batches: the qty_on_hand >= 0 CHECK (036) is DROPPED so
-- the warn/allow modes can record an oversell against the last
-- FEFO batch (its qty goes negative; On Hand = SUM(qty_on_hand)
-- stays exact). Block mode keeps the application-level guarantee
-- in the sale store, so a tenant that never flips the setting
-- sees no behaviour change. Constraint verified on staging
-- before this migration (pg_get_constraintdef):
--   stock_batches_qty_on_hand_check CHECK ((qty_on_hand >= 0))
-- ============================================================================

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS retail_cashier_price_edit_enabled boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS retail_negative_stock_mode text NOT NULL DEFAULT 'block'
        CHECK (retail_negative_stock_mode IN ('block', 'warn', 'allow')),
    ADD COLUMN IF NOT EXISTS retail_auto_hold_on_new_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS retail_default_salesperson_id uuid
        REFERENCES retail_salespersons (id) ON DELETE SET NULL;

ALTER TABLE stock_batches
    DROP CONSTRAINT IF EXISTS stock_batches_qty_on_hand_check;

INSERT INTO _meta.schema_version (version, description)
VALUES (187, 'Retail counter T4 settings (Candela completion T4, Candela D5/O5/O1/I2): tenant_settings += retail_cashier_price_edit_enabled (default true), retail_negative_stock_mode block|warn|allow (default block), retail_auto_hold_on_new_enabled (default false), retail_default_salesperson_id FK retail_salespersons SET NULL; stock_batches qty_on_hand >= 0 CHECK dropped so warn/allow oversell records negative on the last FEFO batch (block mode keeps the store-level guarantee)')
ON CONFLICT (version) DO NOTHING;
