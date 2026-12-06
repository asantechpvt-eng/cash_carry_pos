/* My Section stock counts — shared server gate (Train 43 / G12).
 *
 * Section staff count their OWN section end to end (open → enter →
 * close) from My Section, on the same count machinery the owner and
 * warehouse surfaces drive (lib/inventory.ts) — there is no parallel
 * counting logic. The scope here is never chosen by the caller: it
 * is FORCED to the signed-in member's assigned section, and a count
 * that belongs to any other section (or to all sections) answers
 * 404, exactly as if it did not exist — another section's stock is
 * not this member's business, not even its existence.
 *
 * Money follows the stock-value rule (owner decision, Oct 22,
 * 2026): variance VALUES ride the count detail, so for a role
 * outside STOCK_VALUE_ROLES (section staff in particular) every
 * money field is nulled server-side — quantities stay, values never
 * leave. Owners/supervisors/purchasers/accountants keep the full
 * figures on their own surfaces. */
import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  forbidden,
  requireFeature,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import type { fetchCountDetail } from "@/lib/inventory";
import {
  fetchUserAssignment,
  resolveBranchId,
} from "@/lib/section-inventory-server";
import { canSeeStockValue } from "@/lib/section-inventory";

export interface MySectionCountGate {
  session: NonNullable<Awaited<ReturnType<typeof requireSession>>>;
  role: string;
  sectionId: string;
  branchId: string | null;
  seeValues: boolean;
}

export type MySectionCountGateResult =
  | { gate: MySectionCountGate; denied: null }
  | { gate: null; denied: NextResponse };

export async function mySectionCountGate(): Promise<MySectionCountGateResult> {
  const session = await requireSession();
  if (!session) return { gate: null, denied: unauthorized() };
  const featureDenied = await requireFeature(session, "desi_section_inventory");
  if (featureDenied) return { gate: null, denied: featureDenied };
  const role = (await sessionRole(session)) ?? "";
  const scoped = await withTenant(session.tenantId, async (client) => {
    const assignment = await fetchUserAssignment(client, session.userId);
    if (!assignment.section_id) return null;
    return {
      sectionId: assignment.section_id,
      branchId: await resolveBranchId(client, assignment.branch_id),
    };
  });
  if (!scoped) {
    return {
      gate: null,
      denied: forbidden(
        "Your account has no kitchen section yet — ask the owner to assign your section in Staff first.",
      ),
    };
  }
  return {
    gate: {
      session,
      role,
      sectionId: scoped.sectionId,
      branchId: scoped.branchId,
      seeValues: canSeeStockValue(role),
    },
    denied: null,
  };
}

export type CountDetail = NonNullable<
  Awaited<ReturnType<typeof fetchCountDetail>>
>;

/** Null every money field on a count detail for a role outside the
 *  stock-value set. Quantities (counted / expected / variance qty)
 *  are operational and stay. */
export function stripCountMoney<T extends CountDetail | null>(
  detail: T,
  seeValues: boolean,
): T {
  if (seeValues || !detail) return detail;
  return {
    ...detail,
    lines: detail.lines.map((l) => ({ ...l, variance_value_paisa: null })),
    total_variance_value_paisa: null,
  };
}
