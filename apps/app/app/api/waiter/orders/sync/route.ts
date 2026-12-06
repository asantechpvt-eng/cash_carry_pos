import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, requireSession, unauthorized, requireRestaurantTenant, requireFeature } from "@/lib/api";
import { emitWaiterSyncEvents, syncWaiterOp } from "@/lib/waiter-sync";
import { parseWaiterOp } from "@/lib/waiter-offline";
import type { SyncResultItem } from "@/lib/outbox";

// POST /api/waiter/orders/sync — drain the waiter tablet's offline
// outbox (owner order, Oct 25 2026: the waiter must work offline).
//
// Body: { ops: [WaiterOfflineOp, ...] } (lib/waiter-offline.ts is
// the contract). Each op runs in its OWN tenant transaction, in
// submission order: one bad op can never roll back its neighbours,
// and the response carries a per-op verdict — created / duplicate /
// error(+code, retryable). The waiter removes an op from its queue
// only on created/duplicate; silence is never success (the till's
// Guarantee #1, applied to waiter orders).
//
// The role gate is the WAITERS': the same feature gate as the
// online waiter create/rounds routes. A waiter session syncs only
// its own unpaid dine-in orders — never a settled sale (the till
// sync's owner/supervisor/cashier allowlist is untouched, and this
// route cannot pay anything: waiter ops carry no payments at all).
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const featureDenied = await requireFeature(session, "waiter");
  if (featureDenied) return featureDenied;
  const body = (await req.json().catch(() => null)) as { ops?: unknown } | null;
  if (!body || !Array.isArray(body.ops) || body.ops.length === 0 || body.ops.length > 50) {
    return badRequest("ops must be a non-empty array (max 50)");
  }

  const results: SyncResultItem[] = [];
  for (const rawOp of body.ops) {
    const clientRef =
      rawOp && typeof rawOp === "object" && typeof (rawOp as { clientRef?: unknown }).clientRef === "string"
        ? ((rawOp as { clientRef: string }).clientRef)
        : "unknown";
    let outcome;
    try {
      outcome = await withTenant(session.tenantId, (client) =>
        syncWaiterOp(client, session, rawOp),
      );
    } catch (err) {
      console.error("[waiter-sync] op failed with an unexpected error:", err);
      results.push({
        clientRef,
        status: "error",
        code: "INTERNAL",
        error: "Unexpected server error — the op stays queued",
        retryable: true,
      });
      continue;
    }
    results.push(outcome.verdict);
    // Doorbells AFTER the commit, same events as the online path.
    if (!outcome.alreadyExisted && outcome.detail) {
      const parsed = parseWaiterOp(rawOp);
      if (!("error" in parsed)) {
        await emitWaiterSyncEvents(session.tenantId, session.userId, parsed.op, outcome);
      }
    }
  }
  return NextResponse.json({ results });
}
