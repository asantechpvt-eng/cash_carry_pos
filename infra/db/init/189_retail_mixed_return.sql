-- ============================================================================
-- 189 — Retail mixed sale+return on one invoice (Candela
-- completion T6, owner order Nov 30, 2026: build ALL Candela
-- features except Non-payment till, Candela structure).
-- Candela L1: return lines enter the OPEN bill as negative
-- lines; one invoice mixes returns + sales (press RETURN, scan
-- returns, press RETURN, scan sales — Candela Manual Ch.6).
-- ============================================================================
-- Builds on 001–188. Assumes retail_sales (037) and
-- retail_sale_returns (173) exist — this migration does NOT
-- recreate them.
--
-- Numbering note: the Nov 30 plan put the mixed-return link at
-- 186; T1 took 184 (decimal returns), T2 took 185 (customer
-- types), T3 took 186 (missed sales), T4 took 187 (counter
-- settings) and T5 took 188 (SP Code), so the mixed return lands
-- at 189 here. Later trains shift with it: gift coupons = 190,
-- payroll = 191 (parent-approved numbering: next free wins).
--
-- Design (plan §1.11 — the qty CHECK on retail_sale_items is NOT
-- relaxed): the new sale stores ONLY its positive lines (its
-- total_paisa is the sale total, exactly as a plain sale), and
-- the returns are ordinary return records linked to the new sale
-- so one receipt shows both.
--
-- retail_sale_returns +=
--   new_sale_id — the mixed bill that carried this return.
--     NULL = a standalone return (today's behaviour, every
--     existing row). ON DELETE SET NULL: deleting the mixed
--     bill never rewrites the return's history.
--   netted_paisa — the part of the return's value that offset
--     the new bill's payable instead of leaving the drawer as
--     cash (the customer paid that much less). The split
--     identity becomes refund + credit_reversed + netted =
--     total; existing rows carry netted 0 and satisfy it as
--     before.
--
-- retail_sales +=
--   return_total_paisa — the total value of the returns this
--     bill carried (SUM of the linked returns' total_paisa).
--     0 on every plain sale.
--   return_offset_paisa — the part of that value that touched
--     this bill's money: netted against the payable or handed
--     back in cash (return_total − credit reversed). Day-close
--     and the reports net the bill with it without joining the
--     return tables. 0 on every plain sale.
--
-- No existing row changes value; no money column moves.
-- ============================================================================

ALTER TABLE retail_sale_returns
    ADD COLUMN IF NOT EXISTS new_sale_id uuid
        REFERENCES retail_sales (id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS netted_paisa bigint NOT NULL DEFAULT 0
        CHECK (netted_paisa >= 0);

ALTER TABLE retail_sale_returns
    DROP CONSTRAINT IF EXISTS ck_retail_sale_returns_split;
ALTER TABLE retail_sale_returns
    ADD CONSTRAINT ck_retail_sale_returns_split
        CHECK (refund_paisa + credit_reversed_paisa + netted_paisa = total_paisa);

CREATE INDEX IF NOT EXISTS idx_retail_sale_returns_new_sale
    ON retail_sale_returns (tenant_id, new_sale_id);

ALTER TABLE retail_sales
    ADD COLUMN IF NOT EXISTS return_total_paisa bigint NOT NULL DEFAULT 0
        CHECK (return_total_paisa >= 0),
    ADD COLUMN IF NOT EXISTS return_offset_paisa bigint NOT NULL DEFAULT 0
        CHECK (return_offset_paisa >= 0);

INSERT INTO _meta.schema_version (version, description)
VALUES (189, 'Retail mixed sale+return on one invoice (Candela completion T6, Candela L1): retail_sale_returns += new_sale_id FK retail_sales SET NULL + netted_paisa (split CHECK extended: refund + credit_reversed + netted = total); retail_sales += return_total_paisa + return_offset_paisa (default 0). The new sale stores only positive lines; returns link to it. NULL new_sale_id = standalone return, no behaviour change out of the box.')
ON CONFLICT (version) DO NOTHING;
