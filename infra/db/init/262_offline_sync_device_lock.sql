-- One-main-computer lock (owner Dec 24, 2026): the sync
-- connection belongs to ONE main computer. The desktop app
-- presents a persistent per-computer device key at register
-- time; only its SHA-256 hash is stored here. A register from
-- a DIFFERENT computer is refused while a device row exists —
-- the owner must disconnect the first computer (from Live's
-- Sync settings or from that computer itself) before another
-- computer can connect. Rows created before this migration
-- have no key: they still hold the lock, and the owner clears
-- them once from Live (Disconnect Main Computer) — after that
-- every connection carries a key.
ALTER TABLE offline_sync_devices
  ADD COLUMN IF NOT EXISTS device_key_sha256 text;
