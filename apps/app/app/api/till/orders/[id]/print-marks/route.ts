import { NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  notFound,
  readJson,
  requireRestaurantTenant,
  requireSession,
  unauthorized,
} from "@/lib/api";
import {
  isValidMarkEntry,
  type SlipPrintMarkEntry,
} from "@/lib/slip-print-marks";

// GET | POST /api/till/orders/[id]/print-marks — the server-side
// slip print record (083, Oct 24, 2026).
//
// The REPRINT mark's authority is the server now: a copy printed
// on ANY device shows REPRINT on EVERY device. The device cache
// (localStorage) stays a fast local cache — clients merge these
// marks into it when a slip surface opens, and POST new marks at
// the same moments they write the cache today (browser Print with
// the copy as the job's document, or a QZ job sent).
//
// `[id]` is a server order id — or `local:<clientRef>` for a sale
// that has not synced yet (the server resolves the ref; until the
// sale lands it answers 404 ORDER_NOT_SYNCED and the client keeps
// the marks queued). A mark is stored once, forever:
// (tenant, order, print_key) is UNIQUE and inserts are
// ON CONFLICT DO NOTHING, so a print that happens offline still
// marks once it syncs, never twice. Mere presentation never
// writes here (GET is the read path for that).
//
// No audit row: a print mark is a fact log, not a settings/menu
// change — auditing every print would spam audit_log on every
// kitchen slip. No PIN gate either: printing is not a money
// mutation, and the mark records paper that already left.

async function resolveOrder(
  client: PoolClient,
  tenantId: string,
  id: string,
): Promise<{ id: string; branchId: string } | { notSynced: true } | null> {
  if (id.startsWith("local:")) {
    const ref = id.slice("local:".length);
    if (!isUuid(ref)) return null;
    const res = await client.query(
      "SELECT id, branch_id FROM orders WHERE client_ref = $1 AND tenant_id = $2",
      [ref, tenantId],
    );
    if (res.rowCount === 0) return { notSynced: true };
    return { id: res.rows[0].id, branchId: res.rows[0].branch_id };
  }
  if (!isUuid(id)) return null;
  const res = await client.query(
    "SELECT id, branch_id FROM orders WHERE id = $1",
    [id],
  );
  if (res.rowCount === 0) return null;
  return { id: res.rows[0].id, branchId: res.rows[0].branch_id };
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const { id } = await params;
  const marks = await withTenant(session.tenantId, async (client) => {
    const order = await resolveOrder(client, session.tenantId, id);
    if (!order || "notSynced" in order) return order ?? null;
    const res = await client.query<{
      print_key: string;
      ticket_id: string | null;
      round: number | null;
      banner_kind: string;
      copy_kind: string;
      printed_at: string;
    }>(
      `SELECT print_key, ticket_id, round, banner_kind, copy_kind, printed_at
         FROM slip_prints WHERE order_id = $1 ORDER BY printed_at ASC`,
      [order.id],
    );
    return res.rows.map((r) => ({
      key: r.print_key,
      ticketId: r.ticket_id,
      round: r.round,
      bannerKind: r.banner_kind,
      copyKind: r.copy_kind,
      printedAt: r.printed_at,
    }));
  });
  if (marks === null) return notFound("Order not found");
  if (!Array.isArray(marks)) {
    return NextResponse.json(
      { error: "Order has not synced yet", code: "ORDER_NOT_SYNCED" },
      { status: 404 },
    );
  }
  return NextResponse.json({ marks });
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const { id } = await params;
  const body = (await readJson(req)) ?? {};
  const rawMarks = body.marks;
  if (!Array.isArray(rawMarks) || rawMarks.length === 0) {
    return badRequest("marks must be a non-empty array");
  }
  if (rawMarks.length > 200) {
    return badRequest("marks must carry at most 200 entries");
  }
  const marks = rawMarks.filter((m): m is SlipPrintMarkEntry =>
    isValidMarkEntry(m),
  );
  if (marks.length !== rawMarks.length) {
    return badRequest("marks carry an entry that is not a print key");
  }
  const deviceLabel =
    typeof body.deviceLabel === "string" && body.deviceLabel.length > 0
      ? body.deviceLabel.slice(0, 120)
      : null;
  const stored = await withTenant(session.tenantId, async (client) => {
    const order = await resolveOrder(client, session.tenantId, id);
    if (!order || "notSynced" in order) return order ?? null;
    const kept: string[] = [];
    for (const m of marks) {
      const res = await client.query<{ print_key: string }>(
        `INSERT INTO slip_prints
           (tenant_id, branch_id, order_id, ticket_id, round,
            banner_kind, copy_kind, print_key, printed_by, device_label)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (tenant_id, order_id, print_key) DO NOTHING
         RETURNING print_key`,
        [
          session.tenantId,
          order.branchId,
          order.id,
          m.ticketId,
          m.round,
          m.bannerKind,
          m.copyKind,
          m.key,
          session.userId,
          deviceLabel,
        ],
      );
      if (res.rows[0]) kept.push(res.rows[0].print_key);
    }
    return kept;
  });
  if (stored === null) return notFound("Order not found");
  if (!Array.isArray(stored)) {
    return NextResponse.json(
      { error: "Order has not synced yet", code: "ORDER_NOT_SYNCED" },
      { status: 404 },
    );
  }
  return NextResponse.json({ stored });
}
