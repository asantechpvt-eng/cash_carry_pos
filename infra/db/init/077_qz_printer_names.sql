-- ============================================================================
-- AsanTech POS — 077: QZ Tray printer names (paper-kitchen-print, Part B)
-- ============================================================================
-- Builds on 076 (schema v76). A paper-mode kitchen's slips must land
-- on TWO printers — one in the kitchen, one at the cashier — and a
-- browser print dialog cannot route one job to two printers silently.
-- QZ Tray (free / open-source, running on the cashier PC) can, when
-- the app knows the printers' names AS THE PC KNOWS THEM. This
-- migration adds only that mapping:
--
--   tenant_settings.kitchen_printer_name — the kitchen printer's
--     name on the cashier PC (e.g. "EPSON TM-T20II (Kitchen)").
--   tenant_settings.cashier_printer_name — the cashier printer's
--     name (receipts/bills and the kitchen slip's cashier copy).
--
-- NULL (every existing tenant) = not configured: every print keeps
-- the established browser path, byte-identical. Written only through
-- PUT /api/settings/general (owner + PIN), from Settings → Kitchen.
-- The names are a per-tenant routing hint only — no print ever
-- depends on them succeeding; a QZ failure falls back to the screen
-- presentation, and a print can never block or lose a sale.
-- No RLS change — tenant_settings already carries the tenant policy.
-- ============================================================================

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS kitchen_printer_name text NULL;

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS cashier_printer_name text NULL;

INSERT INTO _meta.schema_version (version, description)
VALUES (77, 'QZ Tray printer names (paper-kitchen-print): tenant_settings.kitchen_printer_name + cashier_printer_name — the printer-name mapping QZ Tray direct printing routes by (kitchen slip -> kitchen printer, bill/receipt + cashier copy -> cashier printer); NULL = not configured, browser print exactly as before; a QZ failure always falls back to the screen presentation')
ON CONFLICT (version) DO NOTHING;
