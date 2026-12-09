import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import type { RetailModuleKey } from "@/lib/retail-roles-core";
import { parseMissedSaleBody } from "@/lib/retail-missed-sales";
import {
  insertMissedSale,
  listMissedSales,
  topMissedSales,
} from "@/lib/retail-missed-sales-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// /api/retail/missed-sales (186, Candela completion T3) — Candela
// O6 missed-sale recording: a customer asked for an item the shop
// could not sell; the cashier records it from the counter's
// Product List popup (POST, any counter role) and purchasing reads
// the demand back in Reports (GET, owner/supervisor — the reports
// module gate, like the exceptions report).
const RECORD_ROLES = ["owner", "supervisor", "cashier"] as const;
const REPORT_ROLES = ["owner", "supervisor"] as const;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 93;

async function gates(
  session: SessionClaims,
  moduleName: RetailModuleKey,
  roles: readonly string[],
) {
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, moduleName);
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...roles]);
  if (denied) return denied;
  return null;
}

function todayInTenantTz(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gates(session, "counter", RECORD_ROLES);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "sell");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseMissedSaleBody(body);
  if (parsed.error || !parsed.input) {
    return badRequest(parsed.error ?? "Invalid missed sale");
  }
  const branchId =
    typeof body.branchId === "string" && body.branchId.trim()
      ? body.branchId.trim()
      : null;

  try {
    const created = await withTenant(session.tenantId, async (client) => {
      const user = await client.query(
        "SELECT full_name AS name FROM users WHERE id = $1",
        [session.userId],
      );
      const row = await insertMissedSale(client, {
        tenantId: session.tenantId,
        input: parsed.input!,
        branchId,
        cashierId: session.userId,
        cashierName: (user.rows[0]?.name as string | undefined) ?? null,
      });
      await audit(
        client,
        session,
        "retail.missed_sale.create",
        "retail_missed_sale",
        row.id,
        {
          product_name: row.product_name,
          qty: row.qty,
          product_id: row.product_id,
        },
      );
      return row;
    });
    return NextResponse.json({ missedSale: created }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gates(session, "reports", REPORT_ROLES);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "reports_view");
  if (permDenied) return permDenied;

  const params = new URL(req.url).searchParams;
  const to = params.get("to") ?? todayInTenantTz();
  const from = params.get("from") ?? to;
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) {
    return badRequest("from and to must be in YYYY-MM-DD format");
  }
  const fromMs = new Date(`${from}T00:00:00Z`).getTime();
  const toMs = new Date(`${to}T00:00:00Z`).getTime();
  if (Number.isNaN(fromMs) || Number.isNaN(toMs) || fromMs > toMs) {
    return badRequest("from must be a valid date on or before to");
  }
  if ((toMs - fromMs) / 86400000 > MAX_RANGE_DAYS) {
    return badRequest(`Range is too large — at most ${MAX_RANGE_DAYS} days`);
  }

  const data = await withTenant(session.tenantId, async (client) => ({
    rows: await listMissedSales(client, { from, to }),
    top: await topMissedSales(client, { from, to }),
  }));
  return NextResponse.json({ from, to, ...data });
}
