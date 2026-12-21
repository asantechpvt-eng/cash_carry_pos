-- AsanTech POS — 255: held bills do not block Shift/Day Close by default
-- ===========================================================================
-- Owner Dec 21, 2026: "Shift Close hold bill paray hon tab bhi close
-- ho sake, hold bill aglay din ya kisi bhi din banda clear kar sake
-- jab chahay".
--
-- 252 added the owner toggle defaulting ON (block). The owner now
-- wants close allowed by default. The column becomes nullable:
-- NULL (never set) reads OFF, an explicit saved true (owner switched
-- the block ON in Settings after this migration) still blocks.
-- Existing true rows are the old 252 default, so they become
-- NULL = default OFF (close allowed, held bills stay pending/safe).
-- ===========================================================================

ALTER TABLE tenant_settings
  ALTER COLUMN retail_block_close_with_held_bills DROP NOT NULL,
  ALTER COLUMN retail_block_close_with_held_bills SET DEFAULT false;

UPDATE tenant_settings
   SET retail_block_close_with_held_bills = NULL,
       updated_at = now()
 WHERE retail_block_close_with_held_bills = true;

INSERT INTO _meta.schema_version (version, description)
VALUES (255, 'Held bills do not block Shift/Day Close by default (owner Dec 21): unset = close allowed, explicit ON = block')
ON CONFLICT (version) DO NOTHING;
