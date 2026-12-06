import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  error,
  readJson,
  requireBakeryTenant,
  requireFeature,
  requireSession,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { parseLeftoverBody } from "@/lib/bakery-leftovers";
import {
  fetchLeftoverShelf,
  fetchLeftoverWriteoffs,
  fetchP1Settings,
  writeOffLeftover,
} from "@/lib/bakery-p1-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// Evening leftover / spoilage write-off (164, Bakery P1) — the
// closing screen: what finished goods are still on the shelf, and
// write them off with a reason. Gated on requireBakeryTenant
// first, then bakery_karkhana. Full access for now (owner decision
// Nov 10 2026) — module gate via requireRetailModule (roles OFF today = full access); roles come later, separately.
async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "karkhana");
}

// GET /api/bakery/leftovers?date=YYYY-MM-DD — the shelf (what is
// left) + today's write-offs. When leftover write-off is switched
// off in settings the shelf is empty, with leftoverEnabled false.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const params = new URL(req.url).searchParams;
  const date =
    params.get("date") ?? new Date().toISOString().slice(0, 10);
  try {
    const data = await withTenant(session.tenantId, async (client) => {
      const settings = await fetchP1Settings(client, session.tenantId);
      const shelf = settings.bakery_leftover_enabled
        ? await fetchLeftoverShelf(client, session.tenantId)
        : [];
      const writeoffs = await fetchLeftoverWriteoffs(client, { date });
      return {
        date,
        leftoverEnabled: settings.bakery_leftover_enabled,
        shelf,
        writeoffs,
      };
    });
    return NextResponse.json(data);
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

// POST /api/bakery/leftovers — write off leftovers:
//   { writeoffDate, productId, batchId?, qty, reason }
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseLeftoverBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const outcome = await withTenant(session.tenantId, async (client) => {
      const settings = await fetchP1Settings(client, session.tenantId);
      if (!settings.bakery_leftover_enabled) {
        return {
          error:
            "Leftover write-off is switched off in Bakery Settings — switch it on first",
          status: 400,
        };
      }
      return writeOffLeftover(client, session, parsed.writeoff);
    });
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ writeoff: outcome.value }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
