-- ============================================================================
-- AsanTech POS — 026 (number confirmed final at merge, Oct 15 2026):
-- Promotions: auto-apply campaigns + coupon-style campaign codes
-- ============================================================================
-- Builds on 001–023 (and, at merge time, on the panel pack's 024 and
-- reservations' 025 — this file touches none of their objects).
--
--   campaigns — a tenant's promotions. A campaign is a percent/fixed
--     discount over the lines it TARGETS ('all' menu items, chosen
--     categories, or chosen items), carrying the schedule conventions
--     of deals (019): valid_from/valid_to DATEs (Asia/Karachi calendar
--     days), a weekdays bitmask (Mon=1..Sun=64), a same-day time
--     window (overnight rejected) — every field nullable, and NULL
--     schedule = always valid, exactly like deals.
--     promo_code NULL means the campaign AUTO-APPLIES at bill time; a
--     code makes it coupon-style (the cashier types the code in the
--     till's discount panel; the code is validated server-side and the
--     campaign then evaluates like any other). Codes are stored
--     UPPERCASE, the till normalizes the same way, and a code is
--     unique per tenant (partial unique index over non-NULL codes).
--     badge_label is what the till prints on a targeted item's card
--     (e.g. "20% OFF") — only auto campaigns carry badges in practice,
--     since a code campaign is invisible until its code is typed.
--
--   campaign_redemptions — the attribution trail, mirroring
--     coupon_redemptions (011): one row per campaign per order with
--     the exact discount_paisa the engine applied, reversed_at set
--     when the order is voided/refunded. Unlike coupons, MANY rows
--     per order are normal (different lines, different campaigns).
--     campaign_id is NULLABLE with the name snapshotted: an offline
--     sale may sync after its campaign was deleted — the reference is
--     nulled and the snapshot carries the history, exactly like dead
--     menu references in the offline path.
--
--   tenant_settings.promotions_stacking — how campaigns and a
--   bill-level discount (rule / manual / loyalty) combine:
--     'highest' (default) — only the larger of the two applies;
--     'combine' — campaigns apply first, the bill-level discount then
--     applies to the remainder.
--
--   orders.discount_source learns 'campaign' (the value written when
--   a campaign supplied an order's discount and no bill-level
--   selection did).
--
-- Campaigns are evaluated INSIDE the one billing engine
-- (@asantech/billing) in the one order path — there is no parallel
-- pricing here, only new rows for it to read.
-- ============================================================================

CREATE TABLE campaigns (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name          text        NOT NULL,
    kind          text        NOT NULL CHECK (kind IN ('percent', 'fixed')),
    value_percent numeric(6,3),
    value_paisa   integer,
    target_type   text        NOT NULL DEFAULT 'all'
                  CHECK (target_type IN ('all', 'categories', 'items')),
    target_ids    jsonb       NOT NULL DEFAULT '[]'::jsonb,
    badge_label   text,
    promo_code    text,
    valid_from    date,
    valid_to      date,
    weekdays      smallint    CHECK (weekdays IS NULL OR (weekdays BETWEEN 1 AND 127)),
    time_from     time,
    time_to       time,
    is_active     boolean     NOT NULL DEFAULT true,
    created_by    uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    CHECK ((kind = 'percent' AND value_percent IS NOT NULL AND value_percent > 0 AND value_percent <= 100 AND value_paisa IS NULL)
        OR (kind = 'fixed' AND value_paisa IS NOT NULL AND value_paisa > 0 AND value_percent IS NULL)),
    CHECK (valid_from IS NULL OR valid_to IS NULL OR valid_to >= valid_from),
    CHECK (time_from IS NULL OR time_to IS NULL OR time_to > time_from)
);
CREATE INDEX idx_campaigns_tenant ON campaigns (tenant_id, is_active);
CREATE UNIQUE INDEX idx_campaigns_tenant_code
    ON campaigns (tenant_id, promo_code) WHERE promo_code IS NOT NULL;

ALTER TABLE campaigns ENABLE ROW LEVEL SECURITY;
CREATE POLICY campaigns_tenant_isolation ON campaigns
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON campaigns TO pos_app;

CREATE TABLE campaign_redemptions (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    campaign_id    uuid        REFERENCES campaigns (id) ON DELETE SET NULL,
    campaign_name  text        NOT NULL,
    order_id       uuid        NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    customer_id    uuid        REFERENCES customers (id) ON DELETE SET NULL,
    discount_paisa integer     NOT NULL CHECK (discount_paisa >= 0),
    reversed_at    timestamptz,
    created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_campaign_redemptions_campaign
    ON campaign_redemptions (tenant_id, campaign_id) WHERE reversed_at IS NULL;
CREATE INDEX idx_campaign_redemptions_order
    ON campaign_redemptions (order_id) WHERE reversed_at IS NULL;

ALTER TABLE campaign_redemptions ENABLE ROW LEVEL SECURITY;
CREATE POLICY campaign_redemptions_tenant_isolation ON campaign_redemptions
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON campaign_redemptions TO pos_app;

-- Stacking rule (see header). A settings row may not exist yet for
-- older tenants — the app reads the column with a 'highest' fallback,
-- and the stacking write upserts the row.
ALTER TABLE tenant_settings
    ADD COLUMN promotions_stacking text NOT NULL DEFAULT 'highest'
        CHECK (promotions_stacking IN ('highest', 'combine'));

-- 'campaign' becomes a first-class discount source (011's check).
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_discount_source_check;
ALTER TABLE orders ADD CONSTRAINT orders_discount_source_check
    CHECK (discount_source IS NULL OR discount_source IN ('rule', 'manual', 'loyalty', 'coupon', 'campaign'));

INSERT INTO _meta.schema_version (version, description)
VALUES (26, 'Promotions: campaigns (percent/fixed, all/categories/items targeting, deals-style schedule, promo_code NULL = auto-apply, badge_label) + campaign_redemptions attribution (name snapshot, nullable campaign ref, reversed_at) + tenant_settings.promotions_stacking (highest|combine) + orders.discount_source learns campaign')
ON CONFLICT (version) DO NOTHING;
