-- AsanTech POS — 252: Held-bill close block is an owner setting
-- ============================================================================
-- Owner Dec 19, 2026: "setting mn option ho hold bill k bgr b
-- shift/day close krny ka ta k owner udr sy is feature ko on off
-- kr sky".
--
-- New tenant_settings flag, ON by default (the Dec 19 guard stays
-- the safe default): while ON, any pending held bill blocks
-- Shift Close and Day Close. The owner can switch it OFF in
-- Settings -> Cash Handling; then close succeeds with held bills
-- still pending and they stay safe for the next session
-- (Alt+T resume or discard) — never auto-deleted either way.
-- Only the owner can change it (server-enforced).
-- ============================================================================

ALTER TABLE tenant_settings
  ADD COLUMN IF NOT EXISTS retail_block_close_with_held_bills boolean NOT NULL DEFAULT true;

INSERT INTO _meta.schema_version (version, description)
VALUES (252, 'Block Shift/Day Close with pending held bills setting (owner Dec 19): owner toggle default ON, OFF lets close succeed with held bills still pending and safe')
ON CONFLICT (version) DO NOTHING;
