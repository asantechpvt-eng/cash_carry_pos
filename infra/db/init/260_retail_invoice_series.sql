-- 260: Invoice number series per origin (owner Dec 24, 2026):
-- "invoice number har session ke apne apne hon, mix na hon —
-- live, offline, counter sab alag series."
--
-- Until now the sequential invoice_no (244) was scoped per
-- tenant+branch+counter, so live bills and offline-pushed bills
-- shared ONE series on the same counter: an offline bill either
-- took a live number or was renumbered into the live series.
-- Now the series is scoped per tenant+branch+counter+ORIGIN:
--   'live'    — bills punched on the live till
--   'offline' — bills punched on the offline main (sync replay)
-- The same number may exist once in each series, never twice
-- inside one series (unique index below is the backstop).
--
-- Backfill: a sale created by offline sync replay always carries
-- printed_invoice_no (249); a live till sale never does. That is
-- the exact discriminator on the live database. On an offline
-- computer's local database the sync worker relabels its own
-- locally punched rows (printed_invoice_no IS NULL) to 'offline'
-- on every run — pulled live rows always carry printed_invoice_no
-- (live-import sets it), so they are never relabelled.
ALTER TABLE retail_sales
  ADD COLUMN IF NOT EXISTS invoice_series text NOT NULL DEFAULT 'live'
  CHECK (invoice_series IN ('live', 'offline'));

UPDATE retail_sales
   SET invoice_series = 'offline'
 WHERE printed_invoice_no IS NOT NULL
   AND invoice_series = 'live';

DROP INDEX IF EXISTS retail_sales_invoice_no_unique;
CREATE UNIQUE INDEX IF NOT EXISTS retail_sales_invoice_series_unique
  ON retail_sales (tenant_id, branch_id, counter_no, invoice_series, invoice_no)
  WHERE invoice_no IS NOT NULL;

INSERT INTO _meta.schema_version (version, description)
VALUES (260, 'Retail invoice_no series per origin: live and offline bills number separately per branch+counter, never mixed (owner Dec 24)')
ON CONFLICT (version) DO NOTHING;
