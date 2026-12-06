import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, requireRole, requireSession, unauthorized, requireRestaurantTenant } from "@/lib/api";
import { syncOfflineSale } from "@/lib/offline";
import type { SyncResultItem } from "@/lib/outbox";
import { emitTenantEvent } from "@/lib/realtime";
import { isFailure } from "@/lib/till";

// POST /api/till/sync — drain the till's offline outbox.
//
// Body: { ops: [OfflineSaleOp, ...] } (lib/outbox.ts is the contract).
// Each op runs in its OWN tenant transaction, in submission order: one
// bad op can never roll back its neighbours, and the response carries a
// per-op verdict — created / duplicate / error(+code, retryable). The
// till removes an op from its queue only on created/duplicate; silence
// is never success (Guarantee #1).
//
// The outbox can carry PAID sales (applyOfflinePayments settles them),
// so this route takes the same role allowlist as the pay route —
// owner / supervisor / cashier only. The outbox's sole client is
// TillApp; a waiter session must never be able to push a settled
// sale through the offline path either (owner flow order, Oct 19 2026).
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const roleDenied = await requireRole(session, ["owner", "supervisor", "cashier"]);
  if (roleDenied) return roleDenied;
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
        syncOfflineSale(client, session, rawOp),
      );
    } catch (err) {
      console.error("[sync] op failed with an unexpected error:", err);
      results.push({
        clientRef,
        status: "error",
        code: "INTERNAL",
        error: "Unexpected server error — the op stays queued",
        retryable: true,
      });
      continue;
    }
    if (isFailure(outcome)) {
      const p = outcome.payload;
      results.push({
        clientRef,
        status: "error",
        code: typeof p.code === "string" ? p.code : "REJECTED",
        error: typeof p.error === "string" ? p.error : "Sync rejected",
        retryable: p.retryable !== false,
      });
      continue;
    }
    const { detail, tickets, priceVariancePaisa, alreadyExisted, paidNow } = outcome;
    results.push({
      clientRef,
      status: alreadyExisted ? "duplicate" : "created",
      orderId: detail.id,
      orderNumber: detail.order_number,
      priceVariancePaisa,
    });
    // Doorbells AFTER the commit, same events as the online path.
    if (!alreadyExisted) {
      await emitTenantEvent(session.tenantId, "order.created", {
        orderId: detail.id,
        orderNumber: detail.order_number,
        branchId: detail.branch_id,
        status: detail.status,
        offline: true,
        actorUserId: session.userId,
      });
      if (tickets.length > 0) {
        await emitTenantEvent(session.tenantId, "ticket.created", {
          orderId: detail.id,
          orderNumber: detail.order_number,
          branchId: detail.branch_id,
          actorUserId: session.userId,
          tickets: tickets.map((t) => ({
            id: t.id,
            stationId: t.station_id,
            stationName: t.station_name,
            round: t.kot_round,
            status: t.status,
          })),
        });
      }
    }
    if (paidNow) {
      await emitTenantEvent(session.tenantId, "order.updated", {
        orderId: detail.id,
        branchId: detail.branch_id,
        reason: "paid",
        offline: true,
        actorUserId: session.userId,
      });
    }
  }
  return NextResponse.json({ results });
}
