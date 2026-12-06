import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireRole,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import {
  ensureOwnerKhataAccount,
  OWNER_KHATA_ROLES,
} from "@/lib/owner-khata";

// GET /api/till/owner-khata/account — find-or-create the tenant's
// owner-khata anchors and return them for the till: the reserved
// customer (to attach to the bill) + the Owner Khata tender. Only the
// two roles that may charge the khata ever need this (owner, cashier).
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const roleDenied = await requireRole(session, OWNER_KHATA_ROLES);
  if (roleDenied) return roleDenied;
  const account = await withTenant(session.tenantId, (client) =>
    ensureOwnerKhataAccount(client, session.tenantId),
  );
  return NextResponse.json({ account });
}
