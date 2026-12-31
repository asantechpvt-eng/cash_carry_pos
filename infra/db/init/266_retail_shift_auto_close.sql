-- ============================================================================
-- AsanTech POS — 266: Shift Auto Close (owner Dec 31, 2026)
-- ============================================================================
-- An owner-only Settings choice (default OFF): when ON, a shift
-- that was left open past its shift window closes BY ITSELF at
-- its own "Cash you should have" (expected) figure, and the row
-- is stamped auto_closed so every surface (Counter History,
-- My Today, Day Close, pending list) can show the plain
-- "Auto closed" tag. Manual Shift Close stays counted-first —
-- this road only ever touches a FORGOTTEN shift (a session row
-- still open on a past business date). OFF (the default) keeps
-- the owner's standing rule: a forgotten shift is never closed
-- by the system; the cashier closes it himself, counted by hand.
-- ============================================================================

ALTER TABLE tenant_settings
  ADD COLUMN IF NOT EXISTS retail_shift_auto_close_enabled boolean NOT NULL DEFAULT false;

ALTER TABLE retail_cash_counts
  ADD COLUMN IF NOT EXISTS auto_closed boolean NOT NULL DEFAULT false;

INSERT INTO _meta.schema_version (version, description)
VALUES (266, 'Shift Auto Close: tenant_settings.retail_shift_auto_close_enabled (default OFF) + retail_cash_counts.auto_closed tag')
ON CONFLICT (version) DO NOTHING;
