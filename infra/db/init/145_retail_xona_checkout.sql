-- ============================================================================
-- AsanTech POS — 145: Retail Xona-parity checkout (Nov 2026)
-- ============================================================================
-- Builds on 001–144. Retail only; restaurant tables untouched.
--
--   1. retail_sales.payment_method gains 'bank_transfer' and
--      'cash_on_delivery' (Xona's other two methods; 037 created
--      cash/card/split, 039 added credit, 139 added jazzcash/
--      easypaisa). Each tender is stored as itself, so the day-close
--      can tell them apart — neither is folded into 'card', and Cash
--      on Delivery is never counted as expected cash (the money is
--      not in hand at the counter).
--   2. Checkout Payment Status (Xona): payment_status
--      'paid' | 'unpaid' | 'partial' (default 'paid'). 'unpaid'
--      stores method 'credit' (the existing Udhaar flow); 'partial'
--      stores method 'cash' with amount_received_paisa < total and
--      the remainder on the customer's credit ledger.
--      amount_received_paisa is what was actually received (given
--      for cash, the total for exact-charge methods, 0 for credit).
--   3. Checkout fields: salesperson_name, note (free text from the
--      modal, printed on the receipt) and sale_date — the business
--      date of the sale. created_at stays the true completion
--      timestamp: the day-close and the reports keep keying off
--      created_at, so a backdated sale never moves a day's figures.
--   4. Per-line checkout overrides on retail_sale_items:
--      discount_paisa (this line's Dis% in paisa, folded into the
--      sale header's discount_paisa so the 037 identity
--      total = subtotal − discount still holds, with the subtotal
--      the sum of the lines' GROSSES) and price_override_paisa
--      (the cashier-set Price, NULL = the resolved catalog /
--      customer / tier price; stored so the override stays
--      auditable).
-- ============================================================================

-- 1. Widen the payment-method CHECK.
ALTER TABLE retail_sales
    DROP CONSTRAINT IF EXISTS retail_sales_payment_method_check;
ALTER TABLE retail_sales
    ADD CONSTRAINT retail_sales_payment_method_check
        CHECK (payment_method IN ('cash', 'card', 'split', 'credit', 'jazzcash', 'easypaisa', 'bank_transfer', 'cash_on_delivery'));

-- 2. Payment Status + amount received.
ALTER TABLE retail_sales
    ADD COLUMN IF NOT EXISTS payment_status text NOT NULL DEFAULT 'paid'
        CHECK (payment_status IN ('paid', 'unpaid', 'partial'));
ALTER TABLE retail_sales
    ADD COLUMN IF NOT EXISTS amount_received_paisa bigint NOT NULL DEFAULT 0
        CHECK (amount_received_paisa >= 0);

-- 3. Sales person, note, sale date.
ALTER TABLE retail_sales
    ADD COLUMN IF NOT EXISTS salesperson_name text,
    ADD COLUMN IF NOT EXISTS note text,
    ADD COLUMN IF NOT EXISTS sale_date date NOT NULL DEFAULT CURRENT_DATE;

-- 4. Per-line Dis% + Price override.
ALTER TABLE retail_sale_items
    ADD COLUMN IF NOT EXISTS discount_paisa bigint NOT NULL DEFAULT 0
        CHECK (discount_paisa >= 0),
    ADD COLUMN IF NOT EXISTS price_override_paisa bigint
        CHECK (price_override_paisa >= 0);

INSERT INTO _meta.schema_version (version, description)
VALUES (145, 'Retail Xona-parity checkout (Nov 2026): retail_sales.payment_method gains bank_transfer/cash_on_delivery; payment_status paid/unpaid/partial + amount_received_paisa; salesperson_name, note, sale_date (created_at stays the completion timestamp); retail_sale_items gains discount_paisa + price_override_paisa (per-line Dis% / Price edit, folded into the header discount so total = subtotal − discount still holds)')
ON CONFLICT (version) DO NOTHING;
