-- ============================================================================
-- AsanTech POS — 220: Customer type "None" (owner Dec 9, 2026 ~21:56)
-- ============================================================================
-- Owner: "ap type mn none ki field b lga do" — Add Customer type
-- dropdown mein None option bhi ho. None = aam customer, koi khaas
-- price nahi (normal rate; sirf wholesale/distributor ko wholesale
-- rate lagta hai). Widen the customers.customer_type CHECK.
-- ============================================================================

DO $$
DECLARE
    c record;
BEGIN
    FOR c IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'customers'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) LIKE '%customer_type%'
    LOOP
        EXECUTE format('ALTER TABLE customers DROP CONSTRAINT %I', c.conname);
    END LOOP;
END $$;

ALTER TABLE customers
    ADD CONSTRAINT customers_customer_type_check
    CHECK (customer_type IN ('retail', 'wholesale', 'distributor', 'none'));

INSERT INTO _meta.schema_version (version, description)
VALUES (220, 'Customer type None (owner Dec 9): customers.customer_type CHECK widened to retail/wholesale/distributor/none; None = normal customer, no special price')
ON CONFLICT (version) DO NOTHING;
