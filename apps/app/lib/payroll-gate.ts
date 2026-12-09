// Payroll role gates, business-type aware (owner order, Dec 5,
// 2026): at retail-family shops the manager (supervisor) has
// COMPLETE payroll + salary + staff access; restaurant tenants keep
// the Oct-22 finance lockdown exactly. The pure role lists live in
// lib/finance-roles.ts (payrollRolesForBusinessType /
// payrollAdminRolesForBusinessType, unit-pinned); this module only
// resolves the caller's tenant business type and applies the same
// PIN-verified requireRole every payroll route carried before.

import { requireRole, type SessionClaims } from "@/lib/api";
import {
  payrollAdminRolesForBusinessType,
  payrollRolesForBusinessType,
} from "@/lib/finance-roles";
import { tenantBusinessType } from "@/lib/features";
import { isRetailFamilyBusinessType } from "@/lib/business-type";
import { requirePermission } from "@/lib/retail-permissions";

/** The payroll money surface gate (was: requireRole(session,
 *  PAYROLL_ROLES, { pin: true })). Retail-family tenants also admit
 *  the supervisor; restaurant tenants are unchanged. */
export async function requirePayrollRole(session: SessionClaims) {
  const businessType = await tenantBusinessType(session.tenantId);
  const denied = await requireRole(
    session,
    payrollRolesForBusinessType(businessType),
    { pin: true },
  );
  if (denied) return denied;
  // Per-user ticks (Dec 9): retail-family tenants also need the
  // Payroll & HR tick (legacy owner/supervisor/accountant have it,
  // so nobody loses access until the owner unticks it).
  if (isRetailFamilyBusinessType(businessType)) {
    return requirePermission(session, "payroll_manage");
  }
  return null;
}

/** The payroll-admin gate (was: requireRole(session,
 *  OWNER_ONLY_ROLES, { pin: true }) — attendance admin, month
 *  register, leave creation). Retail-family tenants also admit the
 *  supervisor; restaurant tenants stay owner-only. */
export async function requirePayrollAdminRole(session: SessionClaims) {
  const businessType = await tenantBusinessType(session.tenantId);
  const denied = await requireRole(
    session,
    payrollAdminRolesForBusinessType(businessType),
    { pin: true },
  );
  if (denied) return denied;
  if (isRetailFamilyBusinessType(businessType)) {
    return requirePermission(session, "payroll_manage");
  }
  return null;
}
