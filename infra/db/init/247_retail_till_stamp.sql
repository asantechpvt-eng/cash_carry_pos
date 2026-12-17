-- 247: Till stamp on drawer money entries (mix audit Dec 17, 2026).
--
-- Cash expenses, supplier payments, customer receipts and manual
-- return refunds recorded only their actor; drawer attribution
-- joined the actor's CURRENT till identity at read time, so any
-- identity change (role change, reassignment) retroactively moved
-- the user's whole history into another counter's drawer. Each
-- entry now stamps the actor's till_counter_no at creation and
-- attribution prefers the stamp forever. A BEFORE INSERT trigger
-- stamps every creation path (till popups, pages, offline sync)
-- so no route can forget; an explicit stamp from code wins.
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS till_counter_no integer
  CHECK (till_counter_no IS NULL OR (till_counter_no >= 1 AND till_counter_no <= 999));
ALTER TABLE supplier_transactions ADD COLUMN IF NOT EXISTS till_counter_no integer
  CHECK (till_counter_no IS NULL OR (till_counter_no >= 1 AND till_counter_no <= 999));
ALTER TABLE credit_transactions ADD COLUMN IF NOT EXISTS till_counter_no integer
  CHECK (till_counter_no IS NULL OR (till_counter_no >= 1 AND till_counter_no <= 999));
ALTER TABLE retail_sale_returns ADD COLUMN IF NOT EXISTS till_counter_no integer
  CHECK (till_counter_no IS NULL OR (till_counter_no >= 1 AND till_counter_no <= 999));
-- Manual returns also had no branch: the same refund counted in
-- every branch's Counter History. Stamp the actor's branch too.
ALTER TABLE retail_sale_returns ADD COLUMN IF NOT EXISTS branch_id uuid
  REFERENCES branches (id) ON DELETE SET NULL;

-- Backfill existing rows once from the actor's current identity —
-- the same figure attribution reads today, so no historical
-- drawer figure changes; from here the stamp is frozen.
UPDATE expenses e SET till_counter_no = u.till_counter_no
  FROM users u
 WHERE u.id = e.created_by AND u.tenant_id = e.tenant_id
   AND e.till_counter_no IS NULL AND u.till_counter_no IS NOT NULL;
UPDATE supplier_transactions t SET till_counter_no = u.till_counter_no
  FROM users u
 WHERE u.id = t.created_by AND u.tenant_id = t.tenant_id
   AND t.till_counter_no IS NULL AND u.till_counter_no IS NOT NULL;
UPDATE credit_transactions t SET till_counter_no = u.till_counter_no
  FROM users u
 WHERE u.id = t.created_by AND u.tenant_id = t.tenant_id
   AND t.till_counter_no IS NULL AND u.till_counter_no IS NOT NULL;
UPDATE retail_sale_returns r SET till_counter_no = u.till_counter_no
  FROM users u
 WHERE u.id = r.created_by AND u.tenant_id = r.tenant_id
   AND r.till_counter_no IS NULL AND u.till_counter_no IS NOT NULL;
UPDATE retail_sale_returns r SET branch_id = u.branch_id
  FROM users u
 WHERE u.id = r.created_by AND u.tenant_id = r.tenant_id
   AND r.branch_id IS NULL AND u.branch_id IS NOT NULL;

CREATE OR REPLACE FUNCTION stamp_till_counter_no() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.till_counter_no IS NULL AND NEW.created_by IS NOT NULL THEN
    SELECT u.till_counter_no INTO NEW.till_counter_no
      FROM users u
     WHERE u.id = NEW.created_by AND u.tenant_id = NEW.tenant_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_expenses_till_stamp ON expenses;
CREATE TRIGGER trg_expenses_till_stamp
  BEFORE INSERT ON expenses
  FOR EACH ROW EXECUTE FUNCTION stamp_till_counter_no();
DROP TRIGGER IF EXISTS trg_supplier_transactions_till_stamp ON supplier_transactions;
CREATE TRIGGER trg_supplier_transactions_till_stamp
  BEFORE INSERT ON supplier_transactions
  FOR EACH ROW EXECUTE FUNCTION stamp_till_counter_no();
DROP TRIGGER IF EXISTS trg_credit_transactions_till_stamp ON credit_transactions;
CREATE TRIGGER trg_credit_transactions_till_stamp
  BEFORE INSERT ON credit_transactions
  FOR EACH ROW EXECUTE FUNCTION stamp_till_counter_no();
CREATE OR REPLACE FUNCTION stamp_return_till_branch() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.created_by IS NOT NULL AND (NEW.till_counter_no IS NULL OR NEW.branch_id IS NULL) THEN
    SELECT COALESCE(NEW.till_counter_no, u.till_counter_no),
           COALESCE(NEW.branch_id, u.branch_id)
      INTO NEW.till_counter_no, NEW.branch_id
      FROM users u
     WHERE u.id = NEW.created_by AND u.tenant_id = NEW.tenant_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_retail_sale_returns_till_stamp ON retail_sale_returns;
CREATE TRIGGER trg_retail_sale_returns_till_stamp
  BEFORE INSERT ON retail_sale_returns
  FOR EACH ROW EXECUTE FUNCTION stamp_return_till_branch();

INSERT INTO _meta.schema_version (version, description)
VALUES (247, 'Retail till stamp: expenses/supplier_transactions/credit_transactions/retail_sale_returns till_counter_no stamped at creation (trigger + backfill) so drawer attribution never moves history when a user identity changes')
ON CONFLICT (version) DO NOTHING;
