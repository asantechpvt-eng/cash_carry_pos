-- ============================================================================
-- AsanTech POS — 162: Main Store at provisioning (Bakery +
-- Department Store pack, Phase B/D6 provision fix)
-- ============================================================================
-- Builds on 001–161. Closes the hole D6 found while seeding the
-- staging demo tenants: migration 157's backfill is one-time, so a
-- tenant onboarded AFTER 157 ran is born with ZERO stock_locations
-- rows and GRN receive / counter FEFO have nowhere to land (the D6
-- seed script worked around it by creating "Main Store" through the
-- locations API when the list came back empty). From here on, no
-- retail-family tenant can be born without one:
--
--   (a) provision_tenant — SAME 9-argument signature, body otherwise
--       identical to 154 (one "Main Branch", code 'MAIN'). For
--       retail-family tenants (retail, bakery, department_store) a
--       kind='store' "Main Store" stock_locations row is created on
--       the new Main Branch, inside the same transaction as the
--       tenant itself — so a failure anywhere in provisioning rolls
--       the location back with the tenant, and no code path that
--       calls the function can birth a location-less tenant.
--       Restaurant / desi_restaurant tenants are untouched: they
--       never use stock_locations (an 041 retail construct; the
--       locations API is retail_catalog-gated, 403 for restaurant,
--       and no restaurant/desi flow reads the table — 157's backfill
--       gave them rows incidentally, but nothing reads them), so no
--       row is created for them and their provisioning behaviour is
--       exactly as today.
--       Idempotent by construction: a fresh tenant has no locations
--       at all, and the insert is still guarded — INSERT ... SELECT
--       ... WHERE NOT EXISTS (no row named 'Main Store' on that
--       branch) plus ON CONFLICT (tenant_id, name) DO NOTHING (the
--       041 UNIQUE) — so a re-run is a no-op, never a duplicate and
--       never an error.
--
--   (b) platform_set_tenant_business_type — recreated with the same
--       guarded insert when the NEW type is retail-family, on the
--       tenant's Main Branch (earliest branch, 157's definition).
--       A restaurant -> bakery / department_store switch otherwise
--       births the same D6 failure (the tenant becomes retail-gated
--       with nowhere to receive stock). Switching away from the
--       retail family, or between restaurant and desi_restaurant,
--       touches no locations. Name fallback mirrors 157: if the
--       plain 'Main Store' name is already taken by another
--       branch's row, the Main Branch gets 'Main Store — Main
--       Branch' instead.
--
--   (c) Backfill — retail-family tenants onboarded after 157 ran
--       (zero locations) get their Main Branch "Main Store" now:
--       the 157 backfill pattern, scoped to the retail family and
--       the Main Branch only. Other branches always get theirs from
--       the branches API, which already creates
--       "Main Store — <branch>" at branch creation. The D6 demo
--       tenants already have their Main Store (seed workaround), so
--       the guard skips them. Restaurant / desi tenants are NOT
--       backfilled — they do not use stock_locations.
--
-- Why a migration, not a route-only fix: provision_tenant IS the
-- provisioning code — a SECURITY DEFINER SQL function. The TS
-- provisionTenant wrapper is a bare SELECT call with no logic of
-- its own, and the repo's own convention (084 Desi template, 154
-- business types) puts provisioning invariants inside the function
-- so creation is atomic and path-independent. A route-level insert
-- would run in a separate transaction after the tenant commits: a
-- failure there births the exact location-less tenant this fixes.
-- (The app ALSO calls a guarded TS helper from the platform routes
-- as defence-in-depth for a code/schema skew window — see
-- lib/provision-main-store.ts — but the function is authoritative.)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- (a) provision_tenant: same 9-arg signature, body identical to 154
--     except the Main Store insert for retail-family tenants.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION provision_tenant(
  p_name              text,
  p_slug              text,
  p_plan_name         text,
  p_monthly_fee_paisa integer,
  p_owner_name        text,
  p_owner_email       text,
  p_owner_password_hash text,
  p_owner_pin_hash    text DEFAULT NULL,
  p_business_type     text DEFAULT 'restaurant'
)
RETURNS TABLE (tenant_id uuid, branch_id uuid, owner_user_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
-- plpgsql: the RETURNS TABLE OUT parameters (tenant_id, branch_id)
-- share names with stock_locations columns, so an unqualified
-- column reference (including ON CONFLICT's inference list) is
-- ambiguous by default. use_column resolves every ambiguous name
-- to the column; the body only ever means the v_* variables, which
-- match no column, so nothing else changes.
#variable_conflict use_column
DECLARE
    v_tenant uuid;
    v_branch uuid;
    v_role   uuid;
    v_user   uuid;
BEGIN
    IF COALESCE(p_business_type, 'restaurant') NOT IN ('restaurant', 'retail', 'desi_restaurant', 'bakery', 'department_store') THEN
        RAISE EXCEPTION 'invalid business type: %', p_business_type
            USING ERRCODE = 'check_violation';
    END IF;

    INSERT INTO tenants (name, slug, status, plan_name, monthly_fee_paisa, business_type)
    VALUES (p_name, p_slug, 'active', p_plan_name, COALESCE(p_monthly_fee_paisa, 0),
            COALESCE(p_business_type, 'restaurant'))
    RETURNING id INTO v_tenant;

    INSERT INTO branches (tenant_id, name, code)
    VALUES (v_tenant, 'Main Branch', 'MAIN')
    RETURNING id INTO v_branch;

    INSERT INTO roles (tenant_id, name, permissions)
    VALUES (v_tenant, 'owner', '{"all": true}'::jsonb)
    RETURNING id INTO v_role;

    INSERT INTO users (tenant_id, branch_id, role_id, full_name, email)
    VALUES (v_tenant, v_branch, v_role, p_owner_name, p_owner_email)
    RETURNING id INTO v_user;

    INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash)
    VALUES (v_user, v_tenant, p_owner_password_hash, p_owner_pin_hash);

    INSERT INTO tenant_settings (tenant_id) VALUES (v_tenant);
    INSERT INTO storefront_settings (tenant_id, branch_id) VALUES (v_tenant, v_branch);

    -- (162) Retail-family tenants are born with a Main Store: GRN
    -- receive / counter FEFO need a location to land in, and 157's
    -- one-time backfill cannot cover tenants onboarded after it
    -- ran. Restaurant / desi tenants never use stock_locations, so
    -- they get no row and their behaviour is exactly as today.
    -- Guarded twice (NOT EXISTS on this branch + the 041 UNIQUE):
    -- a re-run is a no-op, never a duplicate, never an error.
    IF COALESCE(p_business_type, 'restaurant') IN ('retail', 'bakery', 'department_store') THEN
        INSERT INTO stock_locations (tenant_id, name, kind, branch_id)
        SELECT v_tenant, 'Main Store', 'store', v_branch
         WHERE NOT EXISTS (
            -- Table-qualified (with the use_column directive above)
            -- so the OUT parameters can never shadow the columns.
            SELECT 1 FROM stock_locations sl
             WHERE sl.tenant_id = v_tenant
               AND sl.branch_id = v_branch
               AND sl.name = 'Main Store'
         )
        ON CONFLICT (tenant_id, name) DO NOTHING;
    END IF;

    RETURN QUERY SELECT v_tenant, v_branch, v_user;
END $$;
REVOKE ALL ON FUNCTION provision_tenant(text, text, text, integer, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION provision_tenant(text, text, text, integer, text, text, text, text, text) TO pos_app;

-- ----------------------------------------------------------------------------
-- (b) platform_set_tenant_business_type: same shape as 154, plus the
--     guarded Main Store insert when switching INTO the retail
--     family. The Main Branch is the earliest branch (157's
--     definition). Returns zero rows when the tenant is not found,
--     exactly as before.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION platform_set_tenant_business_type(
  p_tenant_id     uuid,
  p_business_type text
)
RETURNS TABLE (tenant_id uuid, business_type text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
-- plpgsql: the RETURNS TABLE OUT parameter (tenant_id) shares its
-- name with stock_locations/branches columns — see the note on
-- provision_tenant above. use_column resolves every ambiguous name
-- to the column; the body only ever means the v_* / p_* variables,
-- which match no column, so nothing else changes. (The column
-- references below are still table-qualified for readability.)
#variable_conflict use_column
DECLARE
    v_main_branch uuid;
    v_loc_id      uuid;
    v_loc_name    text;
BEGIN
    IF p_business_type NOT IN ('restaurant', 'retail', 'desi_restaurant', 'bakery', 'department_store') THEN
        RAISE EXCEPTION 'invalid business type: %', p_business_type
            USING ERRCODE = 'check_violation';
    END IF;

    UPDATE tenants t
       SET business_type = p_business_type, updated_at = now()
     WHERE t.id = p_tenant_id;

    -- (162) Switching INTO the retail family must not birth a
    -- location-less tenant (the D6 failure, via the switch route):
    -- ensure the Main Branch has its "Main Store", same guard as
    -- provision_tenant. Switching away, or between restaurant and
    -- desi, touches no locations. NOTE on aliases: this function's
    -- RETURNS TABLE OUT parameter (tenant_id) shadows the
    -- unqualified column name, so every column reference below is
    -- table-qualified (plpgsql raises "column reference is
    -- ambiguous" otherwise).
    IF p_business_type IN ('retail', 'bakery', 'department_store') THEN
        SELECT b.id INTO v_main_branch
          FROM branches b
         WHERE b.tenant_id = p_tenant_id
         ORDER BY b.created_at, b.name
         LIMIT 1;
        IF v_main_branch IS NOT NULL THEN
            SELECT sl.id INTO v_loc_id
              FROM stock_locations sl
             WHERE sl.tenant_id = p_tenant_id AND sl.name = 'Main Store'
               AND sl.branch_id = v_main_branch
             LIMIT 1;
            IF v_loc_id IS NULL THEN
                INSERT INTO stock_locations (tenant_id, name, kind, branch_id)
                VALUES (p_tenant_id, 'Main Store', 'store', v_main_branch)
                ON CONFLICT (tenant_id, name) DO NOTHING
                RETURNING id INTO v_loc_id;
                IF v_loc_id IS NULL THEN
                    -- Plain name taken by another branch's row: the
                    -- Main Branch gets the suffixed name (157).
                    SELECT sl.id INTO v_loc_id
                      FROM stock_locations sl
                     WHERE sl.tenant_id = p_tenant_id AND sl.name = 'Main Store'
                     LIMIT 1;
                    IF v_loc_id IS NOT NULL AND
                       (SELECT sl2.branch_id FROM stock_locations sl2 WHERE sl2.id = v_loc_id) IS DISTINCT FROM v_main_branch THEN
                        v_loc_name := 'Main Store — Main Branch';
                        INSERT INTO stock_locations (tenant_id, name, kind, branch_id)
                        VALUES (p_tenant_id, v_loc_name, 'store', v_main_branch)
                        ON CONFLICT (tenant_id, name) DO NOTHING
                        RETURNING id INTO v_loc_id;
                    END IF;
                END IF;
            END IF;
        END IF;
    END IF;

    RETURN QUERY
    SELECT t.id, t.business_type FROM tenants t WHERE t.id = p_tenant_id;
END $$;
REVOKE ALL ON FUNCTION platform_set_tenant_business_type(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_set_tenant_business_type(uuid, text) TO pos_app;

-- ----------------------------------------------------------------------------
-- (c) Backfill — retail-family tenants onboarded after 157 ran get
--     their Main Branch "Main Store" now (157's pattern, scoped to
--     the retail family and the Main Branch only). Tenants that
--     already have one (157, or the D6 seed workaround) are skipped
--     by the lookup; restaurant / desi tenants are not backfilled.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
    t             record;
    v_main_branch uuid;
    v_loc_id      uuid;
    v_loc_name    text;
BEGIN
    FOR t IN
        SELECT id FROM tenants
         WHERE business_type IN ('retail', 'bakery', 'department_store')
    LOOP
        SELECT id INTO v_main_branch
          FROM branches
         WHERE tenant_id = t.id
         ORDER BY created_at, name
         LIMIT 1;
        IF v_main_branch IS NULL THEN
            CONTINUE;
        END IF;

        SELECT id INTO v_loc_id
          FROM stock_locations
         WHERE tenant_id = t.id AND name = 'Main Store'
           AND branch_id = v_main_branch
         LIMIT 1;
        IF v_loc_id IS NOT NULL THEN
            CONTINUE;
        END IF;

        INSERT INTO stock_locations (tenant_id, name, kind, branch_id)
        VALUES (t.id, 'Main Store', 'store', v_main_branch)
        ON CONFLICT (tenant_id, name) DO NOTHING
        RETURNING id INTO v_loc_id;
        IF v_loc_id IS NULL THEN
            SELECT id INTO v_loc_id
              FROM stock_locations
             WHERE tenant_id = t.id AND name = 'Main Store'
             LIMIT 1;
            IF v_loc_id IS NOT NULL AND
               (SELECT branch_id FROM stock_locations WHERE id = v_loc_id) IS DISTINCT FROM v_main_branch THEN
                v_loc_name := 'Main Store — Main Branch';
                INSERT INTO stock_locations (tenant_id, name, kind, branch_id)
                VALUES (t.id, v_loc_name, 'store', v_main_branch)
                ON CONFLICT (tenant_id, name) DO NOTHING;
            END IF;
        END IF;
    END LOOP;
END $$;

INSERT INTO _meta.schema_version (version, description)
VALUES (162, 'Main Store at provisioning (Bakery + Department Store pack Phase B/D6 provision fix): provision_tenant recreated (same 9-arg signature) — retail-family tenants (retail, bakery, department_store) are born with a kind=store "Main Store" stock_locations row on their Main Branch, inside the same transaction, guarded by NOT EXISTS on the branch + ON CONFLICT (tenant_id, name) DO NOTHING so a re-run never duplicates; restaurant/desi tenants get no row (they never use stock_locations) and their provisioning is unchanged; platform_set_tenant_business_type recreated with the same guarded insert when switching INTO the retail family (Main Branch = earliest branch, 157 name fallback "Main Store — Main Branch"); backfill gives retail-family tenants onboarded after 157 (zero locations) their Main Branch Main Store (D6 demo tenants already have one via the seed workaround and are skipped)')
ON CONFLICT (version) DO NOTHING;
