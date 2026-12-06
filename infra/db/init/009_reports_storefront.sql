-- ============================================================================
-- AsanTech POS — Phase 8: Full Reports (M11) + Storefront (M12)
--
--   * orders.source — WHERE an order came from: 'pos' (till), 'waiter'
--     (waiter tablet), 'waiter_app' (reserved for a future native waiter
--     app — same API family as 'waiter'), 'online' (public storefront).
--     Every existing order defaults to 'pos'; orders rung by a user whose
--     role is the waiter role are backfilled to 'waiter' (best effort —
--     the tablet and a human waiter share that role, so pre-Phase-8
--     tablet orders read 'waiter', never 'waiter_app').
--   * orders.online_status — the storefront acceptance flow:
--     'pending' | 'accepted' | 'rejected'. Meaningful only for
--     source='online'; till/waiter orders are born 'accepted'.
--   * orders.status gains 'rejected' — the terminal state of a refused
--     online order. Like 'voided' it is excluded from every sales figure
--     (all Phase 4+ reports count status='paid' only — see lib/reports.ts).
--     orders.online_reject_reason keeps the merchant's stated reason.
--   * storefront_settings — one row per tenant: the public ordering
--     page's switches and texts. READS of this table happen through the
--     public storefront path (see storefront_lookup below) but the row
--     itself stays under the normal tenant RLS policy — the public path
--     resolves slug -> tenant id first, then reads under that tenant's
--     context like every other query in the system.
--   * storefront_lookup(slug) — SECURITY DEFINER, the storefront twin of
--     auth_lookup(): the ONE sanctioned cross-tenant read for the public
--     surface. It returns only (tenant_id, tenant_name) for ONE exact
--     slug of an ACTIVE tenant — nothing else about any tenant is
--     reachable without a session.
--   * One index: order_voids (tenant_id, created_at) — the Voids &
--     Refunds Audit report is a time-ordered scan of one tenant's void
--     rows; the existing indexes lead with order_id / tenant_id only.
--     The other Phase 8 reports ride existing indexes (orders
--     tenant+trading_day, kot_tickets tenant+branch+created_at,
--     orders customer partial index), so they get none.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Order origin + online acceptance
-- ---------------------------------------------------------------------------
ALTER TABLE orders
    ADD COLUMN source text NOT NULL DEFAULT 'pos'
        CHECK (source IN ('pos', 'waiter', 'waiter_app', 'online')),
    ADD COLUMN online_status text NOT NULL DEFAULT 'accepted'
        CHECK (online_status IN ('pending', 'accepted', 'rejected')),
    ADD COLUMN online_reject_reason text,
    ADD COLUMN online_note text;

-- Best-effort backfill: orders created by a user holding the waiter role
-- came from the waiter flow; everything else stays 'pos'.
UPDATE orders o
   SET source = 'waiter'
  FROM users u
  JOIN roles r ON r.id = u.role_id
 WHERE o.created_by = u.id
   AND lower(r.name) LIKE 'waiter%';

-- Widen the status CHECK with 'rejected' (the 004 CHECK is unnamed, so
-- find it by its definition rather than guessing the generated name).
DO $$
DECLARE
    cname text;
BEGIN
    SELECT conname INTO cname
      FROM pg_constraint
     WHERE conrelid = 'orders'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%''open''%'
       AND pg_get_constraintdef(oid) LIKE '%''refunded''%'
       AND pg_get_constraintdef(oid) NOT LIKE '%''rejected''%'
     LIMIT 1;
    IF cname IS NOT NULL THEN
        EXECUTE format('ALTER TABLE orders DROP CONSTRAINT %I', cname);
    END IF;
END $$;
ALTER TABLE orders
    ADD CONSTRAINT orders_status_check
        CHECK (status IN ('open', 'held', 'paid', 'voided', 'refunded', 'rejected'));

CREATE INDEX idx_orders_tenant_source_day
    ON orders (tenant_id, source, trading_day);

-- ---------------------------------------------------------------------------
-- Voids & Refunds Audit support: time-ordered per-tenant void scans.
-- ---------------------------------------------------------------------------
CREATE INDEX idx_order_voids_tenant_time
    ON order_voids (tenant_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Storefront settings — one row per tenant.
-- branch_id: the branch online orders are rung on (its open till session
-- carries them, exactly like waiter orders). NULL = the tenant's first
-- active branch. min_order_paisa applies to the items subtotal.
-- ---------------------------------------------------------------------------
CREATE TABLE storefront_settings (
    tenant_id        uuid PRIMARY KEY REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id        uuid REFERENCES branches (id) ON DELETE SET NULL,
    enabled          boolean     NOT NULL DEFAULT false,
    accepting_orders boolean     NOT NULL DEFAULT true,
    headline         text,
    welcome_text     text,
    announcement     text,
    banner_color     text        NOT NULL DEFAULT '#111827',
    min_order_paisa  integer     NOT NULL DEFAULT 0 CHECK (min_order_paisa >= 0),
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE storefront_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY storefront_settings_tenant_isolation ON storefront_settings
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON storefront_settings TO pos_app;

-- ---------------------------------------------------------------------------
-- storefront_lookup(slug) — the public surface's only door into tenant
-- identity. SECURITY DEFINER (runs as the migration owner, bypassing RLS
-- for this one narrow read), STABLE, exact-slug match, active tenants
-- only. Returns at most one row: the tenant id (needed to open the RLS
-- context for the menu read) and the display name. Slugs are public by
-- design — they are the storefront URL — so returning the name is safe;
-- nothing else (no settings, no counts, no other tenants) is exposed.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION storefront_lookup(p_slug text)
RETURNS TABLE (tenant_id uuid, tenant_name text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT t.id, t.name
      FROM tenants t
     WHERE t.slug = p_slug
       AND t.status = 'active'
     LIMIT 1;
$$;
REVOKE ALL ON FUNCTION storefront_lookup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION storefront_lookup(text) TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (9, 'Phase 8: order source + online acceptance, storefront settings, storefront_lookup(), audit index')
ON CONFLICT (version) DO NOTHING;
