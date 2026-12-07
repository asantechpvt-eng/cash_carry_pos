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
  customerExists,
  fetchOutstanding,
  insertCreditEntry,
} from "@/lib/retail-credit-store";
import { parseCreditAmountPaisa, parsePaymentDate } from "@/lib/retail-credit";
import { pgErrorResponse } from "@/lib/pg-errors";

type Ctx = { params: Promise<{ customerId: string }> };

// POST /api/retail/credit/[customerId]/payments — record money
// received from the customer against their outstanding balance.
// Body: { amountPaisa | amount (rupees), method?, note?, date? }.
// `date` (YYYY-MM-DD, Dec 7) is the payment's business date: past
// dates allowed, future dates refused; absent = today. The entry
// is stored as kind 'payment' with a NEGATIVE amount_paisa (a payment
// lowers outstanding — 039's signed-delta rule). The payment method,
// when given, rides in the note so the ledger stays readable without
// a column of its own. A payment may not exceed the outstanding
// balance, and a customer with no balance has nothing to pay against.
export async function POST(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "udhaar");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "credit");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier"]);
  if (denied) return denied;
  const { customerId } = await params;
  if (!isUuid(customerId)) return notFound("Customer not found");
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
      if (!(await customerExists(client, customerId))) {
        return { error: "Customer not found", status: 404 } as const;
      }
      const outstanding = await fetchOutstanding(client, customerId);
      if (outstanding <= 0) {
        return {
          error: "This customer has no outstanding balance to pay against.",
          status: 400,
        } as const;
      }
      if (amountPaisa > outstanding) {
        return {
          error: `Payment of Rs ${(amountPaisa / 100).toLocaleString("en-PK")} is more than the outstanding balance of Rs ${(outstanding / 100).toLocaleString("en-PK")}.`,
          status: 400,
        } as const;
      }
      const next = await insertCreditEntry(client, {
        tenantId: session.tenantId,
        customerId,
        kind: "payment",
        amountPaisa: -amountPaisa,
        note: entryNote,
        createdBy: session.userId,
        createdAt: parsedDate.createdAt,
      });
      await audit(client, session, "retail.credit.payment", "customer", customerId, {
        amount_paisa: amountPaisa,
        outstanding_paisa: next,
        ...(parsedDate.date ? { payment_date: parsedDate.date } : {}),
      });
      return { outstanding_paisa: next } as const;
    });
    if ("error" in outcome) {
      const message = outcome.error ?? "The payment could not be recorded.";
      return outcome.status === 404 ? notFound(message) : badRequest(message);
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
