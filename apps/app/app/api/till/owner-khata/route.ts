import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  optString,
  readJson,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { isFailure } from "@/lib/till";
import { priceToPaisa } from "@/lib/money";
import {
  currentPeriod,
  isValidPeriod,
} from "@/lib/staff-self-orders";
import {
  ownerKhataOverview,
  settleOwnerKhata,
} from "@/lib/owner-khata";

// GET /api/till/owner-khata?period=YYYY-MM — the OWNER'S OWN record:
// outstanding balance, this-week + this-month self-billing totals and
// the month's bill list (date, items, total, who rang it). Owner sees
// the full record; a supervisor sees the totals only (the unified
// record's owner row) — the bill-level detail is the owner's own.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const url = new URL(req.url);
  const periodParam = url.searchParams.get("period");
  const period = periodParam ?? currentPeriod();
  if (!isValidPeriod(period)) return badRequest("period must be YYYY-MM");
  const role = await sessionRole(session);
  const data = await withTenant(session.tenantId, async (client) => {
    const overview = await ownerKhataOverview(client, period);
    return role === "owner" ? overview : { ...overview, bills: [] };
  });
  return NextResponse.json(data);
}

// POST /api/till/owner-khata — settle: { amount|amountPaisa, note? }.
// The owner records a repayment into the till against his khata. An
// append-only 'payment' entry + wasooli journal (Dr Cash / Cr Khata
// Receivable) — old bills are never edited. OWNER ONLY: it is his
// personal account and his money coming back.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const roleDenied = await requireRole(session, ["owner"]);
  if (roleDenied) return roleDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const amount = priceToPaisa({ price: body.amount, pricePaisa: body.amountPaisa });
  if (amount === null || amount <= 0) {
    return badRequest("amount must be a positive amount");
  }
  const note = optString(body.note, 300);
  if (note === undefined) return badRequest("note must be a string");
  const result = await withTenant(session.tenantId, (client) =>
    settleOwnerKhata(client, session, amount, note),
  );
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json(result, { status: 201 });
}
