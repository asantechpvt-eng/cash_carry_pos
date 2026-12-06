-- ============================================================================
-- AsanTech POS — 157: Branch-scoped stock backfill (Bakery +
-- Department Store pack, Phase B/D1, Step 4)
-- ============================================================================
-- Builds on 001–156. The 041 era ends here, deliberately and
-- documented: until now a batch's location_id was NULL = the
-- tenant's main-store pool, sales sold pooled stock across ALL
-- locations, and GRN receive landed in the main store. A chain
-- cannot run on pooled stock (spec §3.1), so this migration gives
-- every branch its own "Main Store" location and maps the legacy
-- NULL-location pool onto the Main Branch's store:
--
--   * Per tenant, per branch: a kind='store' stock_locations row
--     where missing. The Main Branch gets the plain name
--     "Main Store" (reusing a legacy NULL-branch row of that name
--     when one exists, so its identity is preserved); any other
--     branch gets "Main Store — <branch name>".
--     The 041 UNIQUE (tenant_id, name) forces the distinct names —
--     one plain "Main Store" per tenant is all the constraint
--     allows, so the per-branch rows carry their branch in the name.
--   * Every stock_batches row with location_id NULL is set to the
--     Main Branch's "Main Store" location, in one UPDATE per tenant.
--     The NULL pool was always the main store's stock, so this is a
--     relabelling, not a recount — quantities, batch_no, expiry and
--     cost are untouched. For a tenant that already ran two branches
--     before this migration, legacy NULL stock is attributed to the
--     Main Branch; physical per-branch counts after the migration
--     are corrected with the existing stock-adjustment flow (the
--     same escape hatch as the Mutton pool gap, Nov 2026).
--
-- What this migration does NOT do (by design, spec §5):
--   * stock_locations.branch_id stays NULLABLE in the DB (legacy
--     rows); the API refuses NULL-branch locations for bakery /
--     department_store tenants, and retail keeps today's behaviour.
--   * No NOT NULL is added to any column — GRN/counter/transfer
--     branch scoping is enforced in the API (a location→branch
--     check is a join, kept in code, not a DB CHECK).
--   * No rows are deleted. The DO block is idempotent: re-running
--     it reuses the existing locations and finds no NULL batches
--     left to map (new NULL batches can only arrive from retail
--     GRN receive, which still lands in the main store by design).
-- ============================================================================

DO $$
DECLARE
    t            record;
    b            record;
    v_main_branch uuid;
    v_main_store uuid;
    v_loc_id     uuid;
    v_loc_name   text;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        -- Main Branch = the earliest created branch (provision_tenant
        -- creates 'Main Branch' first, code 'MAIN').
        SELECT id INTO v_main_branch
          FROM branches
         WHERE tenant_id = t.id
         ORDER BY created_at, name
         LIMIT 1;
        IF v_main_branch IS NULL THEN
            CONTINUE;
        END IF;

        -- Main Branch's "Main Store": adopt a legacy NULL-branch row
        -- of that name when one exists, reuse a row already tied to
        -- the Main Branch, else insert; if the plain name is taken by
        -- another branch's row, fall back to the suffixed name.
        SELECT id INTO v_loc_id
          FROM stock_locations
         WHERE tenant_id = t.id AND name = 'Main Store' AND branch_id IS NULL
         LIMIT 1;
        IF v_loc_id IS NOT NULL THEN
            UPDATE stock_locations
               SET branch_id = v_main_branch, updated_at = now()
             WHERE id = v_loc_id;
            v_main_store := v_loc_id;
        ELSE
            SELECT id INTO v_loc_id
              FROM stock_locations
             WHERE tenant_id = t.id AND name = 'Main Store'
               AND branch_id = v_main_branch
             LIMIT 1;
            IF v_loc_id IS NULL THEN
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
                        -- Plain name belongs to another branch: the
                        -- Main Branch gets the suffixed name instead.
                        v_loc_name := 'Main Store — Main Branch';
                        INSERT INTO stock_locations (tenant_id, name, kind, branch_id)
                        VALUES (t.id, v_loc_name, 'store', v_main_branch)
                        ON CONFLICT (tenant_id, name) DO NOTHING
                        RETURNING id INTO v_loc_id;
                        IF v_loc_id IS NULL THEN
                            SELECT id INTO v_loc_id
                              FROM stock_locations
                             WHERE tenant_id = t.id AND name = v_loc_name
                             LIMIT 1;
                        END IF;
                    END IF;
                END IF;
            END IF;
            v_main_store := v_loc_id;
        END IF;

        -- Every other branch gets its own "Main Store — <branch>".
        FOR b IN
            SELECT id, name FROM branches
             WHERE tenant_id = t.id AND id <> v_main_branch
             ORDER BY created_at, name
        LOOP
            v_loc_name := 'Main Store — ' || b.name;
            INSERT INTO stock_locations (tenant_id, name, kind, branch_id)
            VALUES (t.id, v_loc_name, 'store', b.id)
            ON CONFLICT (tenant_id, name) DO NOTHING;
        END LOOP;

        -- Map the legacy NULL-location pool onto the Main Branch's
        -- Main Store. Quantities / batch_no / expiry / cost untouched.
        IF v_main_store IS NOT NULL THEN
            UPDATE stock_batches
               SET location_id = v_main_store, updated_at = now()
             WHERE tenant_id = t.id AND location_id IS NULL;
        END IF;
    END LOOP;
END $$;

INSERT INTO _meta.schema_version (version, description)
VALUES (157, 'Branch-scoped stock backfill (Bakery + Department Store pack Phase B/D1): per tenant branch a kind=store "Main Store" stock_locations row (Main Branch keeps the plain name, other branches "Main Store — <branch>" per the 041 UNIQUE (tenant_id, name)); legacy NULL-branch "Main Store" adopted for the Main Branch; all NULL-location stock_batches mapped to the Main Branch Main Store location (quantities/expiry/cost untouched); stock_locations.branch_id stays nullable in the DB, branch scoping enforced in the API')
ON CONFLICT (version) DO NOTHING;
