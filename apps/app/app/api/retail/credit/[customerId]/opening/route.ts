import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  optString,
  readJson,
  forbidden,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import {
  branchLockRefused,
  fetchActorBranchLock,
  lockedBranchId,
  resolveEntryBranchId,
} from "@/lib/branch-stock";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  customerExists,
  insertCreditEntry,
} from "@/lib/retail-credit-store";
import { parseCreditAmountPaisa } from "@/lib/retail-credit";
import { pgErrorResponse } from "@/lib/pg-errors";

type Ctx = { params: Promise<{ customerId: string }> };

// POST /api/retail/credit/[customerId]/opening — seed an existing
// balance when a shop moves onto the system with debts already on
// its paper khata. Body: { amountPaisa | amount (rupees), note? }.
// Stored as kind 'opening' with a POSITIVE amount_paisa. Seeding a
// balance is an owner/supervisor action (the cashier never invents
// opening debt).
export async function POST(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "udhaar");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "credit");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner", "supervisor"]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "customer_receipt");
  if (permDenied) return permDenied;
  const { customerId } = await params;
  if (!isUuid(customerId)) return notFound("Customer not found");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const amountPaisa = parseCreditAmountPaisa(body);
  if (amountPaisa === null) {
    return badRequest("An opening amount is required (amountPaisa or amount in rupees)");
  }
  const note = optString(body.note, 500);
  if (note === undefined) return badRequest("note must be a string");

  const rawBranch =
    (body as Record<string, unknown>).branchId ??
    (body as Record<string, unknown>).branch_id;
  try {
    const role = await sessionRole(session);
    const outcome = await withTenant(session.tenantId, async (client) => {
      if (!(await customerExists(client, customerId))) {
        return { error: "Customer not found", status: 404 } as const;
      }
      // (Mix4 B) The opening lands in a branch like a payment
      // does. With no branch stamp it was consolidated-only:
      // the branch customer ledger understated the balance
      // while the payment cap used the global figure.
      const lock = await fetchActorBranchLock(
        client,
        session.tenantId,
        session.userId,
        role,
      );
      const refused = branchLockRefused(
        lock,
        typeof rawBranch === "string" ? rawBranch : null,
      );
      if (refused) return { error: refused, status: 403 } as const;
      const branchId = resolveEntryBranchId({
        lockedBranchId: lockedBranchId(
          lock,
          typeof rawBranch === "string" ? rawBranch : null,
        ),
        userBranchId: lock.userBranchId,
        mainBranchId: lock.mainBranchId,
      });
      if (branchId !== null) {
        const br = await client.query(
          "SELECT id FROM branches WHERE id = $1 AND is_active = true",
          [branchId],
        );
        if (!br.rowCount) return { error: "Unknown branch", status: 400 } as const;
      }
      const next = await insertCreditEntry(client, {
        tenantId: session.tenantId,
        customerId,
        kind: "opening",
        amountPaisa,
        note: note ?? "Opening balance",
        createdBy: session.userId,
        branchId,
      });
      await audit(client, session, "retail.credit.opening", "customer", customerId, {
        amount_paisa: amountPaisa,
        outstanding_paisa: next.outstanding_paisa,
      });
      return { outstanding_paisa: next.outstanding_paisa } as const;
    });
    if ("error" in outcome) {
      if (outcome.status === 403) return forbidden(outcome.error);
      if (outcome.status === 400) return badRequest(outcome.error);
      return notFound(outcome.error);
    }
    return NextResponse.json(
      { outstanding_paisa: outcome.outstanding_paisa },
      { status: 201 },
    );
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
