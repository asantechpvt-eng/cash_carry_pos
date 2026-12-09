-- ============================================================================
-- AsanTech POS — 218: Separate Card Bank (owner Dec 9, 2026)
-- ============================================================================
-- Owner: "card mn agr payement kryn to card k liye alg bank rkhni h ham ny
-- to uska ledger m alg pta chlna chahye k ye card sy hui h" +
-- "card or bank ki alg alg honi chahey report mn ....abe merge kr k bta
-- rahi h report".
--
-- Card money now has its OWN bank account, separate from the
-- bank-transfer bank (live: MEEZAN). retail_banks.is_card_bank marks the
-- one card bank per tenant; every card sale / split card leg / card
-- supplier payment / card customer receipt posts to it server-side, and
-- every report shows Card and Bank as separate figures — never merged.
--
-- Seed: a tenant that already keeps banks gets a separate "Card Bank"
-- (or an existing bank of that name is marked). Old card legs keep the
-- bank they were recorded with — history is not rewritten; new card
-- money lands in the Card Bank.
-- ============================================================================

ALTER TABLE retail_banks
    ADD COLUMN IF NOT EXISTS is_card_bank boolean NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS uq_retail_banks_one_card_bank
    ON retail_banks (tenant_id) WHERE is_card_bank = true;

-- Mark an existing "Card Bank" if the tenant already made one.
UPDATE retail_banks b SET is_card_bank = true
 WHERE lower(btrim(b.name)) = 'card bank'
   AND NOT EXISTS (
     SELECT 1 FROM retail_banks c
      WHERE c.tenant_id = b.tenant_id AND c.is_card_bank = true);

-- Otherwise create the separate Card Bank for every tenant that
-- already keeps at least one bank (a retail shop with bank accounts).
INSERT INTO retail_banks (tenant_id, name, is_card_bank)
SELECT DISTINCT b.tenant_id, 'Card Bank', true
  FROM retail_banks b
 WHERE NOT EXISTS (
     SELECT 1 FROM retail_banks c
      WHERE c.tenant_id = b.tenant_id AND c.is_card_bank = true)
ON CONFLICT DO NOTHING;

INSERT INTO _meta.schema_version (version, description)
VALUES (218, 'Separate Card Bank (owner Dec 9): retail_banks.is_card_bank (one per tenant), seeded Card Bank for tenants with banks; card money posts to the card bank, reports show Card and Bank separately, never merged')
ON CONFLICT (version) DO NOTHING;
