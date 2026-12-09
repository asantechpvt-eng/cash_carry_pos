import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  optString,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  insertSupplierEntry,
  resolveSupplierEntryBranchId,
  supplierExists,
} from "@/lib/retail-supplier-ledger-store";
import { parseCreditAmountPaisa } from "@/lib/retail-credit";
import { pgErrorResponse } from "@/lib/pg-errors";

type Ctx = { params: Promise<{ supplierId: string }> };

// POST /api/retail/ledgers/suppliers/[supplierId]/opening — seed
// an existing amount owed to the supplier (a balance carried over
// from before the ledger, or from a supplier the shop already owes).
// Stored as kind 'opening' with a POSITIVE amount_paisa. Seeding a
// NEGATIVE opening is not possible here — a negative opening is a
// supplier credit, which belongs in an adjustment, not an opening
// (same rule as the customer opening route).
export async function POST(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "ledgers");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier"]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "supplier_payment");
  if (permDenied) return permDenied;
  const { supplierId } = await params;
  if (!isUuid(supplierId)) return notFound("Supplier not found");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const amountPaisa = parseCreditAmountPaisa(body);
  if (amountPaisa === null) {
    return badRequest("An opening amount is required (amountPaisa or amount in rupees)");
  }
  const note = optString(body.note, 500);
  if (note === undefined) return badRequest("note must be a string");

  try {
    const outcome = await withTenant(session.tenantId, async (client) => {
      if (!(await supplierExists(client, supplierId))) {
        return { error: "Supplier not found", status: 404 } as const;
      }
      // (177, DoE Train B) An opening recorded for a branch counts
      // in that branch's exact payable; without a branch it stays
      // consolidated-only.
      const branch = await resolveSupplierEntryBranchId(
        client,
        (body as Record<string, unknown>).branchId ??
          (body as Record<string, unknown>).branch_id,
      );
      if ("error" in branch) {
        return { error: branch.error, status: 400 } as const;
      }
      const next = await insertSupplierEntry(client, {
        tenantId: session.tenantId,
        supplierId,
        kind: "opening",
        amountPaisa,
        note: note?.trim() ? note.trim() : "Opening balance",
        createdBy: session.userId,
        branchId: branch.branchId,
      });
      await audit(client, session, "retail.supplier.opening", "supplier", supplierId, {
        amount_paisa: amountPaisa,
        payable_paisa: next.payable_paisa,
      });
      return { payable_paisa: next.payable_paisa } as const;
    });
    if ("error" in outcome) {
      const message = outcome.error ?? "The opening balance could not be recorded.";
      return outcome.status === 404 ? notFound(message) : badRequest(message);
    }
    return NextResponse.json({ payable_paisa: outcome.payable_paisa }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
