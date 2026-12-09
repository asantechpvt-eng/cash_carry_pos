-- ============================================================================
-- AsanTech POS — 222: Customer full fields (owner Dec 9, 2026 ~22:03)
-- ============================================================================
-- Owner: "or cutomer add krny wala form b dakhna" — Add Customer form
-- proper: Name, Phone, WhatsApp, Email, Address, City, Type, Credit
-- Limit, Opening Balance, Note. Sirf Name lazmi, baaki sab optional.
-- WhatsApp/City columns add; phone becomes optional (unique only
-- when a phone is actually given).
-- ============================================================================

ALTER TABLE customers
    ADD COLUMN IF NOT EXISTS whatsapp text,
    ADD COLUMN IF NOT EXISTS city text;

ALTER TABLE customers ALTER COLUMN phone DROP NOT NULL;
ALTER TABLE customers ALTER COLUMN phone_normalized DROP NOT NULL;

DROP INDEX IF EXISTS uq_customers_tenant_phone;
CREATE UNIQUE INDEX uq_customers_tenant_phone
    ON customers (tenant_id, phone_normalized)
    WHERE merged_into_id IS NULL AND phone_normalized IS NOT NULL;

INSERT INTO _meta.schema_version (version, description)
VALUES (222, 'Customer full fields (owner Dec 9): customers.whatsapp/city added, phone optional (only Name required), phone unique only when given')
ON CONFLICT (version) DO NOTHING;
