-- ============================================================================
-- AsanTech POS — 227: Receiving payment method (owner Dec 10, 2026 ~04:54)
-- ============================================================================
-- Owner: "Receiving popup m recieving ka payment method ku ni h?"
-- Receiving now names HOW the money came: Cash (drawer), Bank Transfer
-- (named bank), Card (Card Bank) or ACC Account (bande ka naam lazmi,
-- drawer/bank untouched, ACC Account Report). Old rows were all cash
-- in the drawer, so the column defaults to 'cash'.
-- ============================================================================

ALTER TABLE retail_cash_movements
    ADD COLUMN IF NOT EXISTS payment_method text NOT NULL DEFAULT 'cash';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'retail_cash_movements_payment_method_check'
    ) THEN
        ALTER TABLE retail_cash_movements
            ADD CONSTRAINT retail_cash_movements_payment_method_check
            CHECK (payment_method IN ('cash', 'bank_transfer', 'card', 'owner_pocket'));
    END IF;
END $$;

INSERT INTO _meta.schema_version (version, description)
VALUES (227, 'Receiving payment method (owner Dec 10): retail_cash_movements.payment_method cash/bank_transfer/card/owner_pocket, old rows cash')
ON CONFLICT (version) DO NOTHING;
