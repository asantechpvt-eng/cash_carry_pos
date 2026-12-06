-- ============================================================================
-- AsanTech POS — 053: Accountant role (Accounting Dashboard build)
-- ============================================================================
-- The owner asked for a separate ACCOUNTING role: a staff member who
-- manages the restaurant's whole accounting — the books AND the staff
-- salaries — and nothing operational (no till, no menu, no settings).
--
-- Roles in this system are per-tenant NAME rows (roles table), not a
-- database enum: the platform staff flow find-or-creates the row the
-- first time an 'accountant' is provisioned for a tenant, and the
-- app-side lists (lib/staff-roles.ts STAFF_ROLES, lib/finance-roles.ts
-- gate matrix) carry the name from there. So the only database change
-- the role needs is the staff-code prefix: 031's assign_staff_code()
-- falls back to the role's first letter for unlisted roles, which
-- would already yield 'A' — this migration makes it EXPLICIT (and
-- immune to any future role starting with 'a') by replacing the
-- function with the accountant case added. Body otherwise identical
-- to 031's definition (SECURITY DEFINER, same trigger — the trigger
-- itself is untouched, CREATE OR REPLACE FUNCTION rebinds it).
--
-- Numbering note: built as 048 on its branch; renumbered to 053 at
-- merge time because the deploy train landed 050 (kitchen paper
-- mode), 051 (staff attendance) and 052 (staff self orders) first.
-- SQL logic unchanged by the renumber.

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
VALUES (53, 'Accountant role (Accounting Dashboard build): assign_staff_code() gains the explicit accountant -> A staff-code prefix (function replaced, trigger and behaviour otherwise identical to 031). Roles are per-tenant name rows find-or-created by the platform staff flow, so no enum/seed change is needed; the app gate matrix lives in lib/finance-roles.ts (accountant = books + payroll money surface + Accounting Dashboard, PIN-gated with the accountant''s own PIN; salaries stay closed to supervisor — the Oct-12 lock — and till PIN approvals stay owner+supervisor in lib/pin.ts)')
ON CONFLICT (version) DO NOTHING;
