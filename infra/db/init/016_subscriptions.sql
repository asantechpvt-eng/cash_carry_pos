-- ============================================================================
-- AsanTech POS — 016: Platform subscription records (manual, per tenant)
-- ============================================================================
-- Builds on 001–015. One new tenant table:
--
--   subscriptions — AsanTech's own record of which plan each
--   restaurant is on: plan name, period (starts_on / ends_on),
--   optional amount and notes. This is RECORD-KEEPING ONLY, by the
--   owner's explicit decision:
--     * no automated billing is built on it,
--     * NOTHING enforces it — an expired or cancelled record never
--       locks a tenant out, suspends it, or switches a feature off.
--       The expiry policy is the owner's decision, still to be taken;
--       until then the platform only DISPLAYS the derived status.
--     * feature toggles (013) stay manual — a plan never implies a
--       feature set in this pass.
--
--   Append-only history: setting a subscription CLOSES the previous
--   current row (is_current = false, superseded_at stamped) and
--   inserts a new current row — a record is never overwritten, so the
--   tenant page can show the full history. A partial unique index
--   guarantees at most one current row per tenant. Cancellation is
--   explicit (cancelled_at/by on the current row); the row stays
--   current so the page shows "Cancelled" until a new subscription
--   supersedes it.
--
--   Display status is DERIVED, never stored (computed in the app
--   from Asia/Karachi "today"): Cancelled (cancelled_at set) >
--   Expired (ends_on < today) > Expiring (ends_on within 7 days,
--   INCLUDING the end date itself — a subscription is still running
--   ON its ends_on day and expires the day after) > Active
--   (ends_on NULL = open-ended, or more than 7 days away).
--   days_remaining = ends_on - today, also computed server-side.
--
--   RLS: the standard tenant isolation policy, exactly like every
--   other tenant table. Tenant sessions read their own rows under
--   withTenant (the owner-only subscription view); platform
--   reads/writes for a tenant run through withTenant(that tenant) —
--   no cross-tenant read is introduced. The tenants-LIST badge needs
--   one aggregate across tenants, so it uses a SECURITY DEFINER
--   function in the platform_list_tenants() style: subscription
--   fields only, never business data.
-- ============================================================================

CREATE TABLE IF NOT EXISTS subscriptions (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    plan_name     text        NOT NULL,
    starts_on     date        NOT NULL,
    ends_on       date,                       -- NULL = open-ended
    amount_paisa  bigint,                     -- NULL = not recorded
    notes         text,
    is_current    boolean     NOT NULL DEFAULT true,
    cancelled_at  timestamptz,
    cancelled_by  text,                       -- platform admin email
    superseded_at timestamptz,
    created_by    text,                       -- platform admin email
    created_at    timestamptz NOT NULL DEFAULT now()
);

-- At most one CURRENT subscription per tenant (history rows are
-- is_current = false and unconstrained).
CREATE UNIQUE INDEX IF NOT EXISTS uq_subscriptions_one_current
    ON subscriptions (tenant_id) WHERE is_current;

CREATE INDEX IF NOT EXISTS idx_subscriptions_tenant_time
    ON subscriptions (tenant_id, created_at DESC);

ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS subscriptions_tenant_isolation ON subscriptions;
CREATE POLICY subscriptions_tenant_isolation ON subscriptions
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON subscriptions TO pos_app;

-- ----------------------------------------------------------------------------
-- platform_list_current_subscriptions(): for the platform tenants
-- list — each tenant's CURRENT subscription record (AsanTech's own
-- bookkeeping fields only). days_remaining uses the Asia/Karachi
-- calendar day, computed here so every caller agrees.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION platform_list_current_subscriptions()
RETURNS TABLE (
  tenant_id       uuid,
  subscription_id uuid,
  plan_name       text,
  starts_on       text,
  ends_on         text,
  amount_paisa    bigint,
  cancelled       boolean,
  days_remaining  integer
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT s.tenant_id, s.id, s.plan_name,
           s.starts_on::text, s.ends_on::text, s.amount_paisa,
           (s.cancelled_at IS NOT NULL),
           CASE WHEN s.ends_on IS NULL THEN NULL
                ELSE (s.ends_on - (now() AT TIME ZONE 'Asia/Karachi')::date)
           END
      FROM subscriptions s
     WHERE s.is_current;
$$;
REVOKE ALL ON FUNCTION platform_list_current_subscriptions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_list_current_subscriptions() TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (16, 'Platform subscription records: subscriptions (append-only history, one current per tenant; record-keeping only — derived status displayed, never enforced)')
ON CONFLICT (version) DO NOTHING;
