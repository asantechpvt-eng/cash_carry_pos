-- AsanTech POS — 237: Retail printer routing (owner Dec 14, 2026)
-- ============================================================================
-- Direct printer integration for Cash & Carry: the counter already
-- direct-prints the bill slip to printer_settings.invoice_printer
-- (QZ Tray), but there was no retail screen to set that name and no
-- routing for the other two printers a retail shop uses — the
-- barcode LABEL printer and the A4 / REPORT printer. This migration
-- adds those two names beside invoice_printer (the Bill printer).
-- All three are plain Windows printer names as the counter PC knows
-- them; NULL = not configured, printing falls back to the browser
-- dialog exactly as before. No data is rewritten.
-- ============================================================================

ALTER TABLE printer_settings
  ADD COLUMN IF NOT EXISTS label_printer  text,
  ADD COLUMN IF NOT EXISTS report_printer text;

INSERT INTO _meta.schema_version (version, description)
VALUES (237, 'Retail printer routing: label_printer + report_printer on printer_settings beside invoice_printer (Bill printer) — direct printing AsanPrint/QZ with browser fallback (owner Dec 14)')
ON CONFLICT (version) DO NOTHING;
