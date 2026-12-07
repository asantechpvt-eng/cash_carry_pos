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
import {
  fetchSupplierPayable,
  insertSupplierEntry,
  resolveSupplierEntryBranchId,
  supplierExists,
} from "@/lib/retail-supplier-ledger-store";
import { parseCreditAmountPaisa, parsePaymentDate } from "@/lib/retail-credit";
import { pgErrorResponse } from "@/lib/pg-errors";

type Ctx = { params: Promise<{ supplierId: string }> };

// POST /api/retail/ledgers/suppliers/[supplierId]/payments —
// record money paid to the supplier against the payable.
// Body: { amountPaisa | amount (rupees), method?, note?, date? }.
// `date` (YYYY-MM-DD, Dec 7) is the payment's business date: past
// dates allowed, future dates refused; absent = today. The
// entry is stored as kind 'payment' with a NEGATIVE amount_paisa
// (a payment lowers what is owed — the 090 signed-delta rule,
// mirroring the customer payment route). A payment may not exceed
// the payable, and a supplier with no payable has nothing to pay
// against.
export async function POST(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "ledgers");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier"]);
  if (denied) return denied;
  const { supplierId } = await params;
  if (!isUuid(supplierId)) return notFound("Supplier not found");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const amountPaisa = parseCreditAmountPaisa(body);
  if (amountPaisa === null) {
    return badRequest("A payment amount is required (amountPaisa or amount in rupees)");
  }
  const method = optString(body.method, 40);
  if (method === undefined) return badRequest("method must be a string");
  const note = optString(body.note, 500);
  if (note === undefined) return badRequest("note must be a string");
  const parsedDate = parsePaymentDate(body);
  if ("error" in parsedDate) return badRequest(parsedDate.error);
  const entryNote =
    [method ? `Payment by ${method}` : null, note].filter(Boolean).join(" — ") ||
    null;

  try {
    const outcome = await withTenant(session.tenantId, async (client) => {
      if (!(await supplierExists(client, supplierId))) {
        return { error: "Supplier not found", status: 404 } as const;
      }
      const payable = await fetchSupplierPayable(client, supplierId);
      if (payable <= 0) {
        return {
          error: "This supplier has no outstanding payable to pay against.",
          status: 400,
        } as const;
      }
      if (amountPaisa > payable) {
        return {
          error: `Payment of Rs ${(amountPaisa / 100).toLocaleString("en-PK")} is more than the payable of Rs ${(payable / 100).toLocaleString("en-PK")}.`,
          status: 400,
        } as const;
      }
      // (177, DoE Train B) A payment recorded for a branch lowers
      // that branch's exact payable; without a branch it stays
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
        kind: "payment",
        amountPaisa: -amountPaisa,
        note: entryNote,
        createdBy: session.userId,
        branchId: branch.branchId,
        createdAt: parsedDate.createdAt,
      });
      await audit(client, session, "retail.supplier.payment", "supplier", supplierId, {
        amount_paisa: amountPaisa,
        payable_paisa: next,
        ...(parsedDate.date ? { payment_date: parsedDate.date } : {}),
      });
      return { payable_paisa: next } as const;
    });
    if ("error" in outcome) {
      const message = outcome.error ?? "The payment could not be recorded.";
      return outcome.status === 404 ? notFound(message) : badRequest(message);
    }
    return NextResponse.json({ payable_paisa: outcome.payable_paisa }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
