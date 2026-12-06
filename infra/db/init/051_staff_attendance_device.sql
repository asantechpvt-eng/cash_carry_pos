-- ============================================================================
-- AsanTech POS — 051: Staff attendance — biometric device feed + corrections
-- ============================================================================
-- Owner order (Oct 19, 2026): staff attendance comes from a fingerprint
-- machine and lands in the record automatically; staff see only their
-- own attendance; add/edit/delete of attendance belongs to Owner and
-- Manager (the "supervisor" role) only.
--
-- This migration adds the device side of that model:
--
--   employee_profiles.device_user_id — the enrolment ID a staff member
--     has ON the fingerprint machine. Punches carry this ID; it resolves
--     to exactly one staff member per tenant (partial UNIQUE below).
--     NULL = not enrolled on any device.
--
--   attendance_devices — one row per physical machine registered to the
--     tenant (serial number + a per-device key, stored HASHED — the key
--     itself is shown to the owner once at registration and kept in the
--     device's own config, never in code or chat). Devices push punches
--     to the app over the ZKTeco-style ADMS/iclock protocol; the push
--     endpoints authenticate serial + key, NOT a user session.
--
--   attendance_punches — the RAW punch feed, the system-of-record layer
--     UNDER attendance_records. Every accepted punch is kept verbatim
--     (raw_line) so a later human correction never destroys the original
--     machine evidence. Inserts are IDEMPOTENT: the partial identity of
--     a punch is (tenant, device serial, device user id, punch time,
--     punch state) — a device re-sending its buffer changes nothing.
--     user_id is the resolved staff member; NULL = unmatched (the
--     device user id is not mapped to anyone yet — surfaced to
--     owner/manager in the unmatched bucket, never silently dropped).
--
--   attendance_records.source / corrected_at — provenance of a day row:
--     'manual' (default; human-marked incl. self clock-in and approved
--     leave), 'device' (derived from punches), 'correction' (an
--     owner/manager correction, corrected_at stamped). The device
--     recompute only ever creates a day or updates a 'device' day — a
--     manual or corrected day is never overwritten by the machine feed.
--
--   device_lookup(serial) — SECURITY DEFINER, the sanctioned pre-auth
--     cross-tenant read for the push endpoints (same pattern as
--     auth_lookup / storefront_lookup): one exact serial returns only
--     that device's tenant + key hash. Everything after resolution runs
--     inside withTenant(...) under RLS.
--
-- Existing rows: device_user_id NULL, source 'manual', corrected_at
-- NULL — no backfill, behaviour of every existing flow is unchanged.
-- ============================================================================

ALTER TABLE employee_profiles
    ADD COLUMN IF NOT EXISTS device_user_id text NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_employee_profiles_device_user
    ON employee_profiles (tenant_id, device_user_id)
    WHERE device_user_id IS NOT NULL;

ALTER TABLE attendance_records
    ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'manual';

ALTER TABLE attendance_records
    ADD COLUMN IF NOT EXISTS corrected_at timestamptz NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'attendance_records_source_check'
           AND conrelid = 'attendance_records'::regclass
    ) THEN
        ALTER TABLE attendance_records
            ADD CONSTRAINT attendance_records_source_check
            CHECK (source IN ('manual', 'device', 'correction'));
    END IF;
END $$;

-- ----------------------------------------------------------------------------
-- Attendance devices (fingerprint machines) registered to a tenant
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS attendance_devices (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    serial       text        NOT NULL,
    name         text        NOT NULL,
    key_hash     text        NOT NULL,
    is_active    boolean     NOT NULL DEFAULT true,
    last_seen_at timestamptz,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, serial)
);
CREATE INDEX IF NOT EXISTS idx_attendance_devices_tenant
    ON attendance_devices (tenant_id, is_active);

ALTER TABLE attendance_devices ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
         WHERE tablename = 'attendance_devices'
           AND policyname = 'attendance_devices_tenant_isolation'
    ) THEN
        CREATE POLICY attendance_devices_tenant_isolation ON attendance_devices
            USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
            WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
    END IF;
END $$;

-- ----------------------------------------------------------------------------
-- Raw punches from devices (system-of-record feed under attendance_records)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS attendance_punches (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    device_id      uuid        REFERENCES attendance_devices (id) ON DELETE SET NULL,
    device_serial  text        NOT NULL,
    device_user_id text        NOT NULL,
    user_id        uuid        REFERENCES users (id) ON DELETE SET NULL,
    punch_at       timestamptz NOT NULL,
    work_date      date        NOT NULL,
    punch_state    integer     NOT NULL DEFAULT 0,
    verify_mode    integer,
    raw_line       text        NOT NULL,
    created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_attendance_punches_identity
    ON attendance_punches (tenant_id, device_serial, device_user_id, punch_at, punch_state);
CREATE INDEX IF NOT EXISTS idx_attendance_punches_user_date
    ON attendance_punches (tenant_id, user_id, work_date DESC);
CREATE INDEX IF NOT EXISTS idx_attendance_punches_unmatched
    ON attendance_punches (tenant_id, device_user_id, work_date DESC)
    WHERE user_id IS NULL;

ALTER TABLE attendance_punches ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
         WHERE tablename = 'attendance_punches'
           AND policyname = 'attendance_punches_tenant_isolation'
    ) THEN
        CREATE POLICY attendance_punches_tenant_isolation ON attendance_punches
            USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
            WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
    END IF;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON attendance_devices TO pos_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON attendance_punches TO pos_app;

-- ----------------------------------------------------------------------------
-- device_lookup — the push endpoints' only cross-tenant read: one exact
-- serial → that device's tenant + key hash (never key material back out
-- beyond the hash the caller must match).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION device_lookup(p_serial text)
RETURNS TABLE (
  device_id  uuid,
  tenant_id  uuid,
  name       text,
  key_hash   text,
  is_active  boolean
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT d.id, d.tenant_id, d.name, d.key_hash, d.is_active
  FROM attendance_devices d
  WHERE d.serial = p_serial
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION device_lookup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION device_lookup(text) TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (51, 'Staff attendance device feed (owner order Oct 19 2026): employee_profiles.device_user_id (unique per tenant), attendance_devices (serial + hashed per-device key), attendance_punches (raw idempotent punch feed, unmatched = user_id NULL), attendance_records.source (manual/device/correction) + corrected_at, device_lookup() SECURITY DEFINER for the session-less ADMS/iclock push endpoints')
ON CONFLICT (version) DO NOTHING;
