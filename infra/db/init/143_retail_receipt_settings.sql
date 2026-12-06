-- ============================================================================
-- AsanTech POS — 143: Retail receipt customisation (Xona parity, Phase 6)
-- ============================================================================
-- Xona Business Settings lets a shop put its logo, a Thank You Note
-- and a "Scan to Pay" QR code on its receipts. This migration adds
-- the retail side of that, on the FIXED-COLUMN tenant_settings
-- table (003), following the Wave 1/2/3 pattern:
--   retail_receipt_thank_you_note text
--     The line printed at the foot of every retail receipt. NULL =
--     the long-standing default "Thank you for shopping with us.",
--     so tenants that never open the setting see no change at all.
--     An empty string saved through the API also clears back to
--     NULL (the resolver treats blank as unset).
--   retail_receipt_qr_title        text
--     The heading above the QR image on the receipt. NULL = the
--     default "Scan to Pay" (Xona's title). Only shown when a QR
--     image is set.
--   retail_receipt_qr_image_url    text
--     The uploaded QR image, stored on the media volume exactly
--     like menu-item photos and the receipt logo (lib/media.ts
--     storePhoto -> /api/media/<tenant>/<uuid>.<ext>). NULL = no
--     QR section on the receipt. The image is an IMAGE ONLY: it
--     connects to no payment service and holds no credential —
--     the settings screen says so plainly.
--
-- The LOGO is deliberately NOT a new column: the tenant's logo is
-- the existing tenant_settings.receipt_logo_url (027, Invoice
-- Studio) and the retail receipt renders that same field. One logo
-- store for the whole tenant, no second copy.
--
-- No FBR/tax column here and none is implied: FBR stays honestly
-- inactive (067) and this migration touches no tax behaviour.
-- ============================================================================

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS retail_receipt_thank_you_note text,
    ADD COLUMN IF NOT EXISTS retail_receipt_qr_title text,
    ADD COLUMN IF NOT EXISTS retail_receipt_qr_image_url text;

INSERT INTO _meta.schema_version (version, description)
VALUES (143, 'Retail receipt customisation (Xona parity Phase 6): tenant_settings gains retail_receipt_thank_you_note (NULL = default "Thank you for shopping with us."), retail_receipt_qr_title (NULL = default "Scan to Pay") and retail_receipt_qr_image_url (NULL = no QR section; image only, no payment integration). Logo reuses the existing receipt_logo_url (027) — no second logo store.')
ON CONFLICT (version) DO NOTHING;
