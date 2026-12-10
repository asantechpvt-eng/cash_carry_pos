-- ============================================================================
-- AsanTech POS — 230: Receiving type H-Office + no Service Charge (Dec 10)
-- ============================================================================
-- Owner Dec 10, 2026 ~21:33 PKT (screenshot of the Receiving type
-- dropdown): "recieving m ye type ku hai ? service charges to koi
-- h e nai or idr sb types ku ni arahi h-office ku ni raha udr jo
-- ledger bnyn gy wo account idr types mn any chahye".
--
-- Cause: no H-Office account existed on live yet, and the popup
-- only listed the H-Office group when an account existed, so
-- H-Office was silently missing. The popup now always shows the
-- H-Office group (every account as "H-Office — <name>", plus
-- "H-Office — new account" to make one inline). Code-only.
--
-- Service Charge Income (4020): cash and carry has no service
-- charges. For retail tenants with zero entries on the head it is
-- deactivated here, ensureChartOfAccounts no longer seeds it for
-- retail, and the Receiving type list never shows it. A retail
-- tenant that somehow has entries keeps the head untouched.
-- Delivery Income / Other Income / Scrap stay: sensible receiving
-- types, and Scrap already carries entries on live.
-- ============================================================================

UPDATE accounts a
   SET is_active = false
  FROM tenants t
 WHERE t.id = a.tenant_id
   AND t.business_type = 'retail'
   AND a.code = '4020'
   AND a.is_active = true
   AND NOT EXISTS (SELECT 1 FROM journal_lines jl WHERE jl.account_id = a.id)
   AND NOT EXISTS (SELECT 1 FROM retail_cash_movements m WHERE m.account_head_id = a.id);

INSERT INTO _meta.schema_version (version, description)
VALUES (230, 'Receiving type H-Office always shown + new account inline; Service Charge Income deactivated for retail tenants with zero entries and no longer seeded for retail (owner Dec 10)')
ON CONFLICT (version) DO NOTHING;
