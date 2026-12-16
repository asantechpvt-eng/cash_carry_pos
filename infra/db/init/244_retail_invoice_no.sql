-- 244: sequential numeric invoice number per tenant+branch+counter
-- (owner Dec 16: invoice number numbering sequential, branch/counter
-- no duplicate). Backfill existing sales in created order.
ALTER TABLE retail_sales ADD COLUMN IF NOT EXISTS invoice_no bigint;
WITH numbered AS (
  SELECT id, ROW_NUMBER() OVER (
    PARTITION BY tenant_id, branch_id, counter_no
    ORDER BY created_at, id
  ) AS n
  FROM retail_sales
  WHERE invoice_no IS NULL
)
UPDATE retail_sales s SET invoice_no = numbered.n
FROM numbered WHERE s.id = numbered.id;
CREATE UNIQUE INDEX IF NOT EXISTS retail_sales_invoice_no_unique
  ON retail_sales (tenant_id, branch_id, counter_no, invoice_no)
  WHERE invoice_no IS NOT NULL;
INSERT INTO _meta.schema_version (version, description)
VALUES (244, 'Retail sequential invoice_no per tenant+branch+counter, backfilled, unique (owner Dec 16)')
ON CONFLICT (version) DO NOTHING;
