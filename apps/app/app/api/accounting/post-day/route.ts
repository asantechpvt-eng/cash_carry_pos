import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireRole,
  badRequest,
  isUuid,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { ACCOUNTING_BOOKS_ROLES } from "@/lib/finance-roles";
import {
  DATE_RE,
  activeDayPosting,
  computeDayPosting,
  isFailure,
  postDay,
} from "@/lib/accounting";

// GET /api/accounting/post-day?branchId=&tradingDay= — the day's
// canonical figures plus whether they are already posted (and by
// which entry). This is what the Accounting screen's Post-day panel
// shows BEFORE posting, so the owner sees the exact numbers that will
// hit the books.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "accounting");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ACCOUNTING_BOOKS_ROLES, { pin: true });
  if (denied) return denied;
  const q = new URL(req.url).searchParams;
  const branchId = q.get("branchId");
  const tradingDay = q.get("tradingDay");
  if (!branchId || !isUuid(branchId)) return badRequest("branchId is required");
  if (!tradingDay || !DATE_RE.test(tradingDay)) {
    return badRequest("tradingDay must be YYYY-MM-DD");
  }
  const data = await withTenant(session.tenantId, async (client) => {
    const figures = await computeDayPosting(client, branchId, tradingDay);
    const posting = await activeDayPosting(client, branchId, tradingDay);
    return { figures, posted: Boolean(posting), entry_id: posting?.id ?? null };
  });
  return NextResponse.json(data);
}

// POST /api/accounting/post-day — { branchId, tradingDay }
// One balanced journal entry for the whole day (sales, discounts, tax,
// delivery income, payment buckets, COGS, rider fees) built from the
// canonical report rows. Reposting a posted day is a 409
// ALREADY_POSTED — reverse the entry first if the figures changed.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "accounting");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ACCOUNTING_BOOKS_ROLES, { pin: true });
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.branchId)) return badRequest("branchId is required");
  if (typeof body.tradingDay !== "string" || !DATE_RE.test(body.tradingDay)) {
    return badRequest("tradingDay must be YYYY-MM-DD");
  }
  const result = await withTenant(session.tenantId, (client) =>
    postDay(client, session, body.branchId as string, body.tradingDay as string),
  );
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json(result, { status: 201 });
}
