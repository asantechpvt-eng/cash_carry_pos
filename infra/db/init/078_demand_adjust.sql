-- ============================================================================
-- AsanTech POS — 078: Adjust & Approve for stock demands (desi pack)
-- ============================================================================
-- Builds on 077 (schema v77). A demand used to be take-it-or-leave-it:
-- the approver could only approve the quantities exactly as asked, or
-- reject the whole demand. The owner ordered (Oct 22, 2026): when a
-- demand reaches him, the OWNER or the ACCOUNTANT may trim it first —
-- "10 kg manga tha, abhi 8 kg mangwa do" — approve the ADJUSTED
-- demand, have the purchaser buy the final quantities, and have the
-- requester told exactly what changed.
--
-- The adjustment record is deliberately the smallest shape that
-- keeps original + final + who/when/note queryable:
--
--   stock_demand_lines.qty_approved numeric(14,3) NULL
--     — the FINAL approved quantity in base units, written for EVERY
--       line of an adjusted demand (a kept line carries its final
--       qty, a removed line carries 0). NULL means the demand was
--       never adjusted and the final qty is qty_requested — which
--       itself is NEVER overwritten, so the original ask survives
--       in the same row. Effective qty everywhere =
--       COALESCE(qty_approved, qty_requested); a line is removed
--       iff qty_approved = 0 (kept lines are validated > 0 by the
--       app, hence the CHECK allows 0 but never a negative).
--
--   stock_demands.adjusted_by  uuid NULL → users(id)
--   stock_demands.adjusted_at  timestamptz NULL
--   stock_demands.adjust_note  text NULL
--     — the adjustment header: who trimmed the demand, when, and
--       the optional note to the requester. All three stay NULL on
--       a plain approve/reject — an approval where the approver
--       changed nothing manufactures NO adjustment record.
--
-- Adjusting is owner + accountant only, pending demands only, and
-- the nobody-decides-their-own-demand rule covers it like every
-- other decide action — all enforced in lib/section-inventory.ts
-- (DEMAND_ADJUST_ROLES / canPerformDemandAction "adjust") and the
-- decision route. The accountant also JOINS the plain decide set
-- and the demand read set there; he does NOT join
-- DEMAND_MANAGER_ROLES, so the section report, demand creation for
-- arbitrary sections and receiving stay exactly as before.
--
-- No RLS change — both tables already carry their tenant policies
-- (069); these are plain column adds on tables pos_app already
-- reads and writes.
-- ============================================================================

ALTER TABLE stock_demands
    ADD COLUMN IF NOT EXISTS adjusted_by uuid REFERENCES users (id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS adjusted_at timestamptz,
    ADD COLUMN IF NOT EXISTS adjust_note text;

ALTER TABLE stock_demand_lines
    ADD COLUMN IF NOT EXISTS qty_approved numeric(14, 3)
        CHECK (qty_approved IS NULL OR qty_approved >= 0);

INSERT INTO _meta.schema_version (version, description)
VALUES (78, 'Adjust & Approve for stock demands (desi pack, owner order Oct 22 2026): stock_demand_lines.qty_approved (final approved qty in base units; NULL = unadjusted, final = qty_requested; 0 = line removed by the approver; qty_requested is never overwritten) + stock_demands.adjusted_by/adjusted_at/adjust_note (the adjustment header — who/when/note-to-requester; all NULL on a plain approval, which manufactures no adjustment record). Adjust + approve-with-adjustments is owner + accountant only, pending demands only, own-demand 403 applies; the accountant joins DEMAND_DECIDE_ROLES and DEMAND_READ_ROLES in lib/section-inventory.ts but NOT DEMAND_MANAGER_ROLES (no section report, no create-for-any-section, no receive). Purchase list and receiving compare against COALESCE(qty_approved, qty_requested); removed lines never reach the purchase list but stay in the demand record')
ON CONFLICT (version) DO NOTHING;
