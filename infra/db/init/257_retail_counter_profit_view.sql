-- ============================================================================
-- AsanTech POS — 257: Counter F6 cost + F8 profit access
-- (owner Dec 21, 2026: "counter screen par counter username/
-- password se login kar liya lekin F6 aur F8 kaam nahi kar raha,
-- till par counter ko har access deni hai")
-- ============================================================================
-- profit_view was ceiling-locked to owner/supervisor/accountant
-- and stored false for the live counter users, so F6 (cost) and
-- F8 (profit cycle) did nothing on the counter till. The tick
-- ceiling now includes the counter (cashier) role in code; this
-- migration turns the tick ON for existing counter users. The
-- owner can untick it again in Users any time — that stored
-- untick then bands F6/F8 exactly. No other access changes.
-- ============================================================================

INSERT INTO retail_user_permissions (tenant_id, user_id, permission, allowed)
SELECT u.tenant_id, u.id, 'profit_view', true
  FROM users u
  JOIN roles r ON r.id = u.role_id
 WHERE r.name IN ('counter', 'cashier')
   AND EXISTS (SELECT 1 FROM tenants t WHERE t.id = u.tenant_id)
ON CONFLICT (tenant_id, user_id, permission)
DO UPDATE SET allowed = true, updated_at = now();

INSERT INTO _meta.schema_version (version, description)
VALUES (257, 'Counter F6/F8 access (owner Dec 21): profit_view tick ON for existing counter users; ceiling now includes counter role in code, owner can untick in Users to band F6/F8.')
ON CONFLICT (version) DO NOTHING;
