-- 249: Printed invoice number preserved on offline sync
-- (mix audit Dec 18, 2026, slice D).
--
-- An offline bill is printed with the main computer's sequential
-- invoice_no for its branch+counter. On sync the live server
-- assigned its own next number and the printed number was lost:
-- if live had sold in between, the customer's slip number pointed
-- at a different live bill (or none), and two systems could print
-- the same number for different bills with no mapping anywhere.
--
-- printed_invoice_no stores the number exactly as printed. The
-- live invoice_no stays unique per tenant+branch+counter (244):
-- sync keeps the printed number when it is still free on live,
-- otherwise it renumbers to the next live number and this column
-- is the permanent printed-reference mapping. It is deliberately
-- NOT unique: two systems may legitimately have printed the same
-- number, and both mappings must be kept, never merged.
ALTER TABLE retail_sales ADD COLUMN IF NOT EXISTS printed_invoice_no bigint
  CHECK (printed_invoice_no IS NULL OR printed_invoice_no > 0);

CREATE INDEX IF NOT EXISTS retail_sales_printed_invoice_idx
  ON retail_sales (tenant_id, branch_id, counter_no, printed_invoice_no)
  WHERE printed_invoice_no IS NOT NULL;

INSERT INTO _meta.schema_version (version, description)
VALUES (249, 'Retail printed_invoice_no: offline printed invoice reference preserved on sync; live invoice_no kept when free, renumbered with mapping when taken')
ON CONFLICT (version) DO NOTHING;
