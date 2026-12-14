-- 241: Counter role replaces Cashier for retail tenants (owner
-- Dec 15: "counters hi cashier hain"). Rename the per-tenant role
-- row in place: user role_id links and permission ticks unchanged,
-- nobody is locked out. Session layer maps counter -> cashier gate
-- value internally. Matrix rows follow.
UPDATE roles r SET name = 'counter'
  FROM tenants t
 WHERE t.id = r.tenant_id
   AND t.business_type = 'retail'
   AND lower(r.name) = 'cashier'
   AND NOT EXISTS (SELECT 1 FROM roles r2
                    WHERE r2.tenant_id = r.tenant_id
                      AND lower(r2.name) = 'counter');
UPDATE retail_role_permissions p SET role = 'counter'
  FROM tenants t
 WHERE t.id = p.tenant_id
   AND t.business_type = 'retail'
   AND p.role = 'cashier'
   AND NOT EXISTS (SELECT 1 FROM retail_role_permissions p2
                    WHERE p2.tenant_id = p.tenant_id
                      AND p2.role = 'counter'
                      AND p2.module = p.module);
INSERT INTO _meta.schema_version (version, description)
VALUES (241, 'Counter role replaces Cashier for retail tenants: roles + matrix rows renamed in place, ticks unchanged (owner Dec 15)')
ON CONFLICT (version) DO NOTHING;
