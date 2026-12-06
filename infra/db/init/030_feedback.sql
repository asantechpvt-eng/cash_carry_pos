-- ============================================================================
-- AsanTech POS — 030: Customer Feedback module
-- ============================================================================
-- NUMBER: lands as 030 in the final landing order (024 panel,
-- 025 reservations, 026 promotions, 027 invoice, 029 home widgets,
-- 034 notifications). Renamed from the branch-provisional 029 at
-- merge time (file AND version row together) — the
-- table has no dependency on the number.
--
-- Builds on 001–023. One new tenant table:
--
--   feedback — one customer's rating of one visit. Collected two
--   ways, both PUBLIC (no session): the storefront's order
--   confirmation screen (source 'storefront', tied to the order just
--   placed) and a shareable page /feedback/<tenant-slug> (source
--   'link') whose QR the restaurant prints for the counter. Rows are
--   written only through the slug-resolved tenant RLS context (the
--   lib/storefront.ts threat model: the slug is the only cross-tenant
--   door, everything after it runs inside withTenant) — a submission
--   can only ever land in the tenant whose slug was used.
--
--   order_id links the order when the reference resolves (the typed
--   invoice/order number is matched inside the tenant to the most
--   recent order carrying it); invoice_ref keeps what the customer
--   actually typed either way. ONE feedback per order: the partial
--   unique index below backs the upsert in lib/feedback.ts — a
--   repeat submission for the same order UPDATES that order's row
--   (a customer fixing a fat-finger rating) instead of piling up
--   duplicates. Link submissions that name no order (order_id NULL)
--   are unconstrained.
--
--   Ratings are plain 1–5 integers (overall is required; food /
--   service / staff / ambiance are optional), recommend is an
--   optional yes/no, remarks free text. Feedback is NEVER displayed
--   publicly — the only reader is the tenant's Feedback page
--   (owner/supervisor, behind the "feedback" feature key).
--
--   The platform feature key "feedback" needs NO schema change —
--   feature keys are data in tenant_features (013) with
--   absence-means-enabled semantics, so the key is simply a new
--   value the code knows about (lib/feature-keys.ts). No rows are
--   inserted: every tenant keeps the default (enabled) until the
--   platform switches it off.
--
--   RLS: the standard tenant isolation policy, exactly like every
--   other tenant table.
-- ============================================================================

CREATE TABLE IF NOT EXISTS feedback (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    order_id    uuid        REFERENCES orders (id) ON DELETE SET NULL,
    invoice_ref text,
    name        text,
    phone       text,
    overall     integer     NOT NULL CHECK (overall BETWEEN 1 AND 5),
    food        integer     CHECK (food IS NULL OR food BETWEEN 1 AND 5),
    service     integer     CHECK (service IS NULL OR service BETWEEN 1 AND 5),
    staff       integer     CHECK (staff IS NULL OR staff BETWEEN 1 AND 5),
    ambiance    integer     CHECK (ambiance IS NULL OR ambiance BETWEEN 1 AND 5),
    recommend   boolean,
    remarks     text,
    source      text        NOT NULL CHECK (source IN ('storefront', 'link')),
    created_at  timestamptz NOT NULL DEFAULT now()
);

-- Newest-first reads for the admin page (period filters + list).
CREATE INDEX IF NOT EXISTS idx_feedback_tenant_created
    ON feedback (tenant_id, created_at DESC);

-- One feedback per order (repeat submission updates the same row).
CREATE UNIQUE INDEX IF NOT EXISTS uq_feedback_order
    ON feedback (order_id) WHERE order_id IS NOT NULL;

ALTER TABLE feedback ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS feedback_tenant_isolation ON feedback;
CREATE POLICY feedback_tenant_isolation ON feedback
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON feedback TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (30, 'Customer Feedback module: feedback table (public storefront + link collection, one row per order, owner/supervisor dashboard); the "feedback" platform feature key is data-only under 013 absence-means-enabled — no tenant_features rows needed')
ON CONFLICT (version) DO NOTHING;
