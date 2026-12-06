-- ============================================================================
-- 188 — Retail SP Code / item-wise salesperson (Candela
-- completion T5, owner order Nov 30, 2026: build ALL Candela
-- features except Non-payment till, Candela structure).
-- Candela D3/I3: the SP Code grid column (first column when
-- Item Wise Sales Person is on) + the salesperson-wise sales
-- report (Candela C-11/C-12 equivalent).
-- ============================================================================
-- Builds on 001–187. Assumes retail_salespersons (173),
-- retail_sale_items (037) and tenant_settings (001) exist —
-- this migration does NOT recreate them.
--
-- Numbering note: the Nov 30 plan put SP Code at 185, then
-- 186, then 187; T1 took 184 (decimal returns), T2 took 185
-- (customer types), T3 took 186 (missed sales) and T4 took 187
-- (counter settings), so SP Code lands at 188 here. Later
-- trains shift with it: mixed sale+return = 189, gift coupons
-- = 190, payroll = 191 (parent-approved numbering: next free
-- wins).
--
-- retail_salespersons +=
--   code — the Candela SP Code (e.g. "SP1"): a short code per
--     salesperson, shown in the SP Code column, on the printed
--     slip next to the line, and in the salesperson-wise
--     report. Nullable (existing rows keep NULL and show the
--     name instead); unique per tenant case-insensitively when
--     set (partial unique index), same rule as the name.
--
-- retail_sale_items +=
--   salesperson_id — the per-line salesperson. NULL = the line
--     follows the bill-level salesperson (retail_sales.
--     salesperson_id, 173), exactly today's behaviour. ON
--     DELETE SET NULL matches the bill-level FK: deleting a
--     salesperson never rewrites history, the line falls back
--     to the bill-level snapshot.
--
-- tenant_settings +=
--   retail_item_wise_salesperson_enabled — Candela's Item Wise
--     Sales Person switch. Default FALSE (today: no SP Code
--     column anywhere; the bill-level picker only). When ON the
--     counter shows the SP Code column (first in Classic, a
--     select on each Cards line) and new lines may carry their
--     own salesperson. Old bills keep displaying either way.
--
-- No money columns move; no existing row changes value.
-- ============================================================================

ALTER TABLE retail_salespersons
    ADD COLUMN IF NOT EXISTS code text;

CREATE UNIQUE INDEX IF NOT EXISTS uq_retail_salespersons_tenant_code
    ON retail_salespersons (tenant_id, lower(btrim(code)))
    WHERE code IS NOT NULL;

ALTER TABLE retail_sale_items
    ADD COLUMN IF NOT EXISTS salesperson_id uuid
        REFERENCES retail_salespersons (id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_retail_sale_items_salesperson
    ON retail_sale_items (tenant_id, salesperson_id);

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS retail_item_wise_salesperson_enabled boolean NOT NULL DEFAULT false;

INSERT INTO _meta.schema_version (version, description)
VALUES (188, 'Retail SP Code / item-wise salesperson (Candela completion T5, Candela D3/I3): retail_salespersons += code (nullable, unique per tenant case-insensitive when set); retail_sale_items += salesperson_id FK retail_salespersons SET NULL + index (tenant_id, salesperson_id); tenant_settings += retail_item_wise_salesperson_enabled (default false). NULL line salesperson = bill-level default, no behaviour change out of the box.')
ON CONFLICT (version) DO NOTHING;
