-- ============================================================================
-- AsanTech POS — 221: Supplier full fields (owner Dec 9, 2026 ~22:01)
-- ============================================================================
-- Owner: "supplier ki fields km h yrr supplier ka dakho kya kya
-- chezain likhty hoty hn us hisb sy supplier add krny ka form bnao"
-- — Add Supplier form proper: Name, Phone, WhatsApp, Email, Address,
-- City, NTN, Contact Person, Opening Balance, Note. WhatsApp/City/NTN
-- columns did not exist yet; add them to the ONE suppliers master.
-- ============================================================================

ALTER TABLE suppliers
    ADD COLUMN IF NOT EXISTS whatsapp text,
    ADD COLUMN IF NOT EXISTS city text,
    ADD COLUMN IF NOT EXISTS ntn text;

INSERT INTO _meta.schema_version (version, description)
VALUES (221, 'Supplier full fields (owner Dec 9): suppliers.whatsapp/city/ntn added; Add Supplier form Name/Phone/WhatsApp/Email/Address/City/NTN/Contact Person/Opening Balance/Note')
ON CONFLICT (version) DO NOTHING;
