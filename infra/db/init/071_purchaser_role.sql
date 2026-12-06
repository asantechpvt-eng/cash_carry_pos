-- ============================================================================
-- AsanTech POS — 071: Purchaser role (Desi section demands)
-- ============================================================================
-- The owner asked for a PURCHASER on the restaurant staff: the
-- person who goes to the market. When a section raises a stock
-- demand (069), the purchaser is told alongside the owner/manager;
-- once a demand is APPROVED he buys against the vendor-grouped
-- purchase list and RECEIVES what he brought from his own login —
-- the demand closes and the stock lands in the ledger exactly as
-- an owner receive did. Approval stays owner/supervisor (money
-- control); the purchaser never approves, never sees reports.
--
-- Roles in this system are per-tenant NAME rows (roles table), not
-- a database enum: the platform staff flow find-or-creates the row
-- the first time a 'purchaser' is provisioned for a tenant, and the
-- app-side lists (lib/staff-roles.ts STAFF_ROLES, the registration
-- matrix in lib/staff-attendance.ts, the demand gate lists in
-- lib/section-inventory.ts) carry the name from there. So the only
-- database change the role needs is the staff-code prefix: 031's
-- assign_staff_code() falls back to the role's first letter for
-- unlisted roles, which would already yield 'P' — this migration
-- makes it EXPLICIT (and immune to any future role starting with
-- 'p') by replacing the function with the purchaser case added.
-- Body otherwise identical to 031's definition as amended by 053
-- (SECURITY DEFINER, same trigger — the trigger itself is
-- untouched, CREATE OR REPLACE FUNCTION rebinds it).

CREATE OR REPLACE FUNCTION assign_staff_code() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    role_name text;
    prefix text;
    next_n integer;
BEGIN
    IF NEW.staff_code IS NOT NULL AND NEW.staff_code <> '' THEN
        RETURN NEW;
    END IF;
    SELECT name INTO role_name FROM roles WHERE id = NEW.role_id;
    prefix := CASE lower(coalesce(role_name, ''))
                WHEN 'owner' THEN 'O'
                WHEN 'supervisor' THEN 'S'
                WHEN 'cashier' THEN 'C'
                WHEN 'waiter' THEN 'W'
                WHEN 'kitchen' THEN 'K'
                WHEN 'rider' THEN 'R'
                WHEN 'accountant' THEN 'A'
                WHEN 'purchaser' THEN 'P'
                ELSE upper(left(coalesce(nullif(role_name, ''), 'staff'), 1))
              END;
    SELECT coalesce(max(substring(staff_code from 2)::integer), 0) + 1
      INTO next_n
      FROM users
     WHERE tenant_id = NEW.tenant_id
       AND staff_code ~ ('^' || prefix || '[0-9]+$');
    NEW.staff_code := prefix || lpad(next_n::text, 3, '0');
    RETURN NEW;
END;
$$;

INSERT INTO _meta.schema_version (version, description)
VALUES (71, 'Purchaser role (Desi section demands): assign_staff_code() gains the explicit purchaser -> P staff-code prefix (function replaced, trigger and behaviour otherwise identical to 031/053). Roles are per-tenant name rows find-or-created by the platform staff flow, so no enum/seed change is needed; the app gate lists live in lib/staff-roles.ts (canonical list + label), lib/staff-attendance.ts (registration matrix: owner creates any role, supervisor may also create a purchaser — an operational role with no approval or report powers), lib/section-inventory.ts (demand read/receive role lists include purchaser; decide/report stay owner+supervisor) and lib/notifications.ts (stock_demand_new also fans out to purchasers; on approve purchasers are told the demand is ready to buy; a receive BY a purchaser notifies owner+supervisor)')
ON CONFLICT (version) DO NOTHING;
