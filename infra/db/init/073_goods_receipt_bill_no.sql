-- ============================================================================
-- AsanTech POS — 072: Goods receipts carry the supplier's bill number
-- ============================================================================
-- Builds on 001–071.
--
-- Train 36A (Warehouse screen) adds a DIRECT PURCHASE flow: the buyer
-- picks a supplier, types the lines that actually arrived (with the
-- rate on the supplier's bill) and an optional bill number, and the
-- goods land in stock in one step. Under the hood it is the existing
-- purchase-order store (017): a PO created already-'ordered' and
-- received in full in the same transaction through
-- receivePurchaseOrder() — so a direct purchase is indistinguishable
-- from a PO delivery everywhere downstream (Suppliers view, the
-- ledger, the future Expenses AUTO lines). The one field the 017
-- shape had nowhere to keep is the supplier's BILL NUMBER for that
-- delivery: it belongs on the receipt (one delivery = one bill),
-- not on the PO header (a PO can be delivered in parts, each with
-- its own bill). Nullable, no backfill — receipts written before
-- this migration simply have no bill number recorded.
-- ============================================================================

ALTER TABLE goods_receipts
    ADD COLUMN IF NOT EXISTS bill_no text;

INSERT INTO _meta.schema_version (version, description)
VALUES (72, 'Goods receipts bill number (Train 36A Warehouse): goods_receipts.bill_no — the supplier bill number for a delivery, recorded by the Warehouse direct-purchase flow (a PO created ordered + received in full via the existing 017 receive path). Nullable; pre-072 receipts keep NULL.')
ON CONFLICT (version) DO NOTHING;
