import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireRole,
  sessionRole,
  audit,
  badRequest,
  isUuid,
  optString,
  readJson,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requirePermission } from "@/lib/retail-permissions";
import { isRetailMatrixRole, normalizeRetailRole } from "@/lib/retail-roles-core";

const COLS = `id, branch_id, invoice_printer, kot_printer, kds_routing,
  label_printer, report_printer, created_at, updated_at`;

// GET /api/settings/printers?branchId= — the branch's printer routing, or
// the tenant-wide default when the branch has no row of its own.
// Storage only in Phase 2; the ESC/POS print bridge arrives later.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  // Owner/supervisor always; a counter login holding the
  // "Printer settings (this PC)" tick reads the shop default
  // names too (its own PC settings stay local). Saving shop
  // defaults (PUT below) stays owner-only.
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  let designOnly = false;
  if (roleDenied) {
    const role = normalizeRetailRole(await sessionRole(session));
    if (!role || !isRetailMatrixRole(role)) return roleDenied;
    const tickDenied = await requirePermission(session, "printer_settings");
    // Owner Dec 23: template save ke baad bhi counter slip purani.
    // Counter ke paas printer_settings tick na ho to design read
    // 403 ho jata tha aur print local Classic par gir jata tha.
    // Shop slip design har signed-in retail user ko milega (sirf
    // design, printer names nahi) taake har print wahi template ho.
    if (tickDenied) designOnly = true;
  }
  const branchId = new URL(req.url).searchParams.get("branchId");
  if (branchId !== null && !isUuid(branchId)) {
    return badRequest("branchId is invalid");
  }
  const designRow = await withTenant(session.tenantId, async (client) => {
    const r = await client.query(
      "SELECT retail_slip_design FROM tenant_settings LIMIT 1",
    ).catch(() => null);
    return r?.rows[0]?.retail_slip_design ?? null;
  }).catch(() => null);
  if (designOnly) {
    return NextResponse.json({ printers: null, slipDesign: designRow });
  }
  const row = await withTenant(session.tenantId, async (client) => {
    if (branchId) {
      const own = await client.query(
        `SELECT ${COLS} FROM printer_settings WHERE branch_id = $1 ORDER BY (invoice_printer IS NULL), updated_at DESC`,
        [branchId],
      );
      if (own.rowCount && own.rowCount > 0) return { ...own.rows[0], scope: "branch" };
    }
    const fallback = await client.query(
      `SELECT ${COLS} FROM printer_settings WHERE branch_id IS NULL ORDER BY (invoice_printer IS NULL), updated_at DESC`,
    );
    if (fallback.rowCount && fallback.rowCount > 0) {
      return { ...fallback.rows[0], scope: "tenant" };
    }
    return {
      id: null,
      branch_id: branchId,
      invoice_printer: null,
      kot_printer: null,
      label_printer: null,
      report_printer: null,
      kds_routing: {},
      scope: branchId ? "branch" : "tenant",
    };
  });
  return NextResponse.json({ printers: row, slipDesign: designRow });
}

// PUT /api/settings/printers — upsert routing for a branch (or the
// tenant default when branchId is omitted).
export async function PUT(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ["owner"]); // owner session; PIN gate design save rok deta tha (Dec 23)
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const branchId = body.branchId ?? null;
  if (branchId !== null && !isUuid(branchId)) {
    return badRequest("branchId is invalid");
  }
  const invoicePrinter = optString(body.invoicePrinter, 200);
  if (invoicePrinter === undefined) return badRequest("invoicePrinter must be a string");
  const kotPrinter = optString(body.kotPrinter, 200);
  if (kotPrinter === undefined) return badRequest("kotPrinter must be a string");
  // (237, owner Dec 14) Retail routing: the barcode label printer
  // and the A4 / report printer beside invoice_printer (the Bill
  // printer). Absent key keeps the stored name, so an older
  // caller saving only invoice/kot never wipes them.
  const labelPrinter =
    body.labelPrinter === undefined ? undefined : optString(body.labelPrinter, 200);
  if (labelPrinter === undefined && body.labelPrinter !== undefined) {
    return badRequest("labelPrinter must be a string");
  }
  const reportPrinter =
    body.reportPrinter === undefined ? undefined : optString(body.reportPrinter, 200);
  if (reportPrinter === undefined && body.reportPrinter !== undefined) {
    return badRequest("reportPrinter must be a string");
  }
  const slipDesign =
    body.slipDesign === undefined ? undefined : body.slipDesign;
  if (
    slipDesign !== undefined &&
    (typeof slipDesign !== "object" || slipDesign === null || Array.isArray(slipDesign))
  ) {
    return badRequest("slipDesign must be an object");
  }
  const kdsRouting = body.kdsRouting ?? {};
  if (typeof kdsRouting !== "object" || Array.isArray(kdsRouting)) {
    return badRequest("kdsRouting must be an object");
  }

  const designRow = await withTenant(session.tenantId, async (client) => {
    const r = await client.query(
      "SELECT retail_slip_design FROM tenant_settings LIMIT 1",
    ).catch(() => null);
    return r?.rows[0]?.retail_slip_design ?? null;
  }).catch(() => null);
  const row = await withTenant(session.tenantId, async (client) => {
    if (branchId) {
      const branch = await client.query(
        "SELECT id FROM branches WHERE id = $1",
        [branchId],
      );
      if (branch.rowCount === 0) return null;
    }
    const existing = await client.query<{
      id: string;
      label_printer: string | null;
      report_printer: string | null;
    }>(
      "SELECT id, label_printer, report_printer FROM printer_settings WHERE branch_id IS NOT DISTINCT FROM $1 ORDER BY (invoice_printer IS NULL), updated_at DESC",
      [branchId],
    );
    let res;
    if (existing.rowCount && existing.rowCount > 0) {
      res = await client.query(
        `UPDATE printer_settings
            SET invoice_printer = $2, kot_printer = $3, kds_routing = $4,
                label_printer = $5, report_printer = $6,
                updated_at = now()
          WHERE id = $1 RETURNING ${COLS}`,
        [
          existing.rows[0].id,
          invoicePrinter,
          kotPrinter,
          JSON.stringify(kdsRouting),
          labelPrinter === undefined ? existing.rows[0].label_printer : labelPrinter,
          reportPrinter === undefined ? existing.rows[0].report_printer : reportPrinter,
        ],
      );
    } else {
      res = await client.query(
        `INSERT INTO printer_settings
           (tenant_id, branch_id, invoice_printer, kot_printer, kds_routing,
            label_printer, report_printer)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${COLS}`,
        [
          session.tenantId,
          branchId,
          invoicePrinter,
          kotPrinter,
          JSON.stringify(kdsRouting),
          labelPrinter ?? null,
          reportPrinter ?? null,
        ],
      );
    }
    if (slipDesign !== undefined) {
      // Shop-wide slip design (259): every PC/counter/offline
      // print applies it; tenant_settings syncs live <-> offline.
      await client.query(
        `INSERT INTO tenant_settings (tenant_id, retail_slip_design)
         VALUES ($1, $2::jsonb)
         ON CONFLICT (tenant_id) DO UPDATE
           SET retail_slip_design = EXCLUDED.retail_slip_design,
               updated_at = now()`,
        [session.tenantId, JSON.stringify(slipDesign)],
      );
    }
    await audit(client, session, "settings.printers.update", "printer_settings", res.rows[0].id, {
      branch_id: branchId,
    });
    return res.rows[0];
  });
  if (!row) return badRequest("Branch not found");
  return NextResponse.json({ printers: row });
}
