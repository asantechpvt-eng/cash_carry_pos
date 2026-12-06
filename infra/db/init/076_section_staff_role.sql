-- ============================================================================
-- AsanTech POS — 076: Section Staff role (one login per kitchen section)
-- ============================================================================
-- The owner asked for a role PER SECTION (Oct 21 2026): each
-- kitchen section gets its own login, and the person holding it
-- raises stock demands for his section from that login. Sections
-- are per-tenant and dynamic, so this is ONE new role value —
-- 'section_staff' — bound to a MANDATORY inventory section: the
-- binding is what makes it "that section's own role". Creation
-- (POST /api/staff) refuses the role without an active section of
-- the tenant, and the member's demands are forced to his section
-- server-side (lib/section-inventory.ts resolveDemandSection).
-- Everything else composes Train 28 (069) as it stands: his whole
-- surface is My Section (fail-closed nav allowlist in
-- lib/staff-roles.ts, landing in lib/role-landing.ts), the demand
-- decide/receive role lists do NOT include him, and the requester
-- notifications reach him by user id like any other requester.
--
-- Roles in this system are per-tenant NAME rows (roles table), not
-- a database enum: the staff flow find-or-creates the row the
-- first time a 'section_staff' is provisioned for a tenant. So the
-- only database change the role needs is the staff-code prefix:
-- 031's assign_staff_code() falls back to the role's first letter
-- for unlisted roles, which for 'section_staff' would be 'S' — a
-- COLLISION with the supervisor's prefix — so this migration makes
-- the mapping explicit: section_staff -> 'D' (verified unused;
-- existing prefixes are O/S/C/W/K/R/A/P). The function is replaced
-- with the new case added; body otherwise identical to 071's
-- definition (SECURITY DEFINER, same trigger — the trigger itself
-- is untouched, CREATE OR REPLACE FUNCTION rebinds it).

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
                WHEN 'section_staff' THEN 'D'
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
VALUES (76, 'Section Staff role (one login per kitchen section): assign_staff_code() gains the explicit section_staff -> D staff-code prefix (function replaced, trigger and behaviour otherwise identical to 031/053/071; the first-letter fallback would have collided with supervisor S). Roles are per-tenant name rows find-or-created by the staff flow, so no enum/seed change is needed; the app side lives in lib/staff-roles.ts (canonical list + label + fail-closed nav allowlist: /, /my-section, /account), lib/staff-attendance.ts (registration matrix: owner creates any role, supervisor may also create a section_staff — a junior operational role), lib/role-landing.ts (lands on /my-section), POST /api/staff (the role REQUIRES an active section of the tenant — 400 without one — and the user row is born with section_id set), the section/role PUT routes (his section can be changed but never cleared while he holds the role; the role can only be given to a member who already has a section) and lib/section-inventory.ts (resolveDemandSection forces his demands to his own section; decide/receive lists unchanged — he never approves or receives)')
ON CONFLICT (version) DO NOTHING;
