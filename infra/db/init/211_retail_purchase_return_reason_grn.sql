-- ============================================================================
-- AsanTech POS — 211: Purchase returns linked to a GRN + reason required
-- (owner Dec 7, 2026: "purchase return ka b option add krna hai" —
-- supplier ko maal wapas). Drafted as 197, applied on staging only;
-- renumbered to 211 (next free above live max 210) for the live ship.
-- Idempotent: staging already carries these columns from the draft,
-- live does not — IF NOT EXISTS makes both apply cleanly.
--
-- What already existed (059, Wave 1 d3): RTV drafts + send, FEFO
-- stock deduction, supplier-ledger/payable reduction for sent
-- returns, audit. What was missing: no link to the GRN the goods
-- came from (so nothing stopped returning MORE than a GRN
-- received), no reason anywhere, and no way to start a return
-- from a GRN — the Stock-screen form was free-text supplier +
-- product + qty only.
--
-- This migration:
--   * retail_purchase_returns.reason — why the goods go back
--     (required at the API from now on; old rows keep '' so the
--     NOT NULL add is safe on live data).
--   * retail_purchase_returns.grn_id — the GRN being returned
--     against (NULL for the old free-form returns).
--   * retail_purchase_return_lines.grn_item_id — the exact GRN
--     line a return line comes from, so the server can cap the
--     return at received-minus-already-returned per line.
-- ============================================================================

ALTER TABLE retail_purchase_returns
  ADD COLUMN IF NOT EXISTS reason text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS grn_id uuid REFERENCES retail_grns (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_retail_purchase_returns_grn
  ON retail_purchase_returns (tenant_id, grn_id);

ALTER TABLE retail_purchase_return_lines
  ADD COLUMN IF NOT EXISTS grn_item_id uuid REFERENCES retail_grn_items (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_retail_purchase_return_lines_grn_item
  ON retail_purchase_return_lines (grn_item_id);

INSERT INTO _meta.schema_version (version, description)
VALUES (211, 'Purchase return from a GRN (owner Dec 7): retail_purchase_returns.reason (required at API) + grn_id, retail_purchase_return_lines.grn_item_id — caps a return at received-minus-already-returned per GRN line')
ON CONFLICT (version) DO NOTHING;
