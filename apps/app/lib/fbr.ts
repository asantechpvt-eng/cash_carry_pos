// FBR integration (Phase 9, module M13) — Guarantee #11 made code:
// FBR is *live-ready*, test and live are unmistakably separate, and a
// failure is LOUD but never blocks a sale.
//
// Flow: a payment finalizes (till pay route, or an offline sale landing
// at sync) → applyFbrForPaidOrder() runs INSIDE that same transaction:
//   1. No settings row / enabled=false → nothing happens (not an FBR
//      branch; the order simply carries no fiscal record).
//   2. Enabled → the next fiscal number is allocated from fbr_counters
//      (continuous per branch — invoice numbers never gap from OUR
//      side and never repeat; a failed submission KEEPS its number,
//      retry re-submits the same number).
//   3. The QR payload is built (invoice no, POS ID, seller NTN, date/
//      time, total, tax — the fields FBR's QR carries) and stored as
//      text; the QR image is rendered from it at read time, never
//      stored.
//   4. Submission goes through submitFbr(): TEST mode is a local
//      simulator (no network, response stamped TEST); LIVE mode POSTs
//      to the configured endpoint with the configured token — and when
//      those credentials are absent it fails loudly instead of
//      pretending. VINC shipped "FBR in test mode" with no number or
//      QR on receipts at all; here test mode still produces the real
//      number + QR, stamped TEST, and live mode fails in the open.
//   5. The verdict lands on the order (fbr_status test|live|failed,
//      fbr_response, fbr_error) and in the audit log. A 'failed' order
//      is retried from the board via POST .../fbr-retry.
import type { PoolClient } from "pg";
import { audit, type SessionClaims } from "@/lib/api";
import { fail, type ApiFailure } from "@/lib/till";

export type { ApiFailure };

export interface FbrSettingsRow {
  id: string;
  branch_id: string;
  enabled: boolean;
  mode: "test" | "live";
  pos_id: string | null;
  api_url: string | null;
  api_token: string | null;
}

/** What an API may show: everything except the credential itself. */
export function publicFbrSettings(row: FbrSettingsRow | null) {
  if (!row) {
    return {
      enabled: false,
      mode: "test" as const,
      pos_id: null,
      api_url: null,
      has_token: false,
      configured: false,
    };
  }
  return {
    enabled: row.enabled,
    mode: row.mode,
    pos_id: row.pos_id,
    api_url: row.api_url,
    has_token: Boolean(row.api_token),
    configured: true,
  };
}

export async function getFbrSettings(
  client: PoolClient,
  branchId: string,
): Promise<FbrSettingsRow | null> {
  const res = await client.query(
    "SELECT * FROM fbr_settings WHERE branch_id = $1",
    [branchId],
  );
  return (res.rows[0] as FbrSettingsRow) ?? null;
}

export interface FbrPayload {
  invoice_no: string;
  pos_id: string;
  ntn: string | null;
  datetime: string;
  total_paisa: number;
  tax_paisa: number;
}

/** The QR content: a compact JSON document carrying exactly the fields
 *  an FBR QR encodes (POS ID, invoice/USIN number, seller NTN, date &
 *  time, total sale value, total tax). Amounts in paisa — unambiguous,
 *  and the same integers the books carry. */
export function buildQrPayload(p: FbrPayload): string {
  return JSON.stringify({
    ver: 1,
    pos_id: p.pos_id,
    invoice_no: p.invoice_no,
    ntn: p.ntn,
    datetime: p.datetime,
    total_paisa: p.total_paisa,
    tax_paisa: p.tax_paisa,
  });
}

export interface FbrSubmitResult {
  ok: boolean;
  status: "test" | "live" | "failed";
  response: Record<string, unknown>;
  error: string | null;
}

/** The one network seam. Test mode never touches the network. */
export async function submitFbr(
  settings: FbrSettingsRow,
  payload: FbrPayload,
): Promise<FbrSubmitResult> {
  if (settings.mode === "test") {
    return {
      ok: true,
      status: "test",
      response: {
        mode: "TEST",
        simulated: true,
        invoice_no: payload.invoice_no,
        message:
          "TEST MODE — simulated FBR acceptance. This invoice was NOT submitted to FBR.",
        accepted_at: new Date().toISOString(),
      },
      error: null,
    };
  }
  // Live mode: refuse loudly when the branch has no real endpoint or
  // credential configured — "enabled" must never be a hollow word.
  if (!settings.api_url || !settings.api_token) {
    return {
      ok: false,
      status: "failed",
      response: { mode: "LIVE", simulated: false },
      error:
        "FBR live mode is on but no API endpoint/token is configured for this branch — the sale completed, this invoice still needs submission",
    };
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(settings.api_url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${settings.api_token}`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      /* keep raw text */
    }
    if (!res.ok) {
      return {
        ok: false,
        status: "failed",
        response: { mode: "LIVE", http_status: res.status, body: parsed },
        error: `FBR endpoint returned HTTP ${res.status} — the sale completed, this invoice still needs submission`,
      };
    }
    return {
      ok: true,
      status: "live",
      response: { mode: "LIVE", http_status: res.status, body: parsed },
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      status: "failed",
      response: { mode: "LIVE", simulated: false },
      error: `FBR submission failed (${err instanceof Error ? err.message : "network error"}) — the sale completed, this invoice still needs submission`,
    };
  }
}

interface OrderFbrLite {
  id: string;
  branch_id: string;
  order_number: number;
  grand_total_paisa: number;
  tax_total_paisa: number;
  paid_at: string | null;
  fbr_invoice_no: string | null;
  fbr_status: string | null;
}

/** Allocate-or-reuse the fiscal number, build the payload, submit, and
 *  stamp the verdict on the order. Runs inside the caller's payment
 *  transaction; idempotent (an order with a non-failed verdict is left
 *  alone), and it NEVER throws for an FBR-side problem — failures are
 *  data on the order, not exceptions in the payment path. */
export async function applyFbrForPaidOrder(
  client: PoolClient,
  session: SessionClaims,
  orderId: string,
): Promise<{ invoice_no: string; status: string } | null> {
  const res = await client.query<OrderFbrLite>(
    `SELECT id, branch_id, order_number, grand_total_paisa,
            tax_total_paisa, paid_at::text AS paid_at, fbr_invoice_no, fbr_status
       FROM orders WHERE id = $1`,
    [orderId],
  );
  const order = res.rows[0];
  if (!order) return null;
  if (order.fbr_invoice_no && order.fbr_status && order.fbr_status !== "failed") {
    return { invoice_no: order.fbr_invoice_no, status: order.fbr_status };
  }
  const settings = await getFbrSettings(client, order.branch_id);
  if (!settings || !settings.enabled) return null;

  let invoiceNo = order.fbr_invoice_no;
  if (!invoiceNo) {
    if (!settings.pos_id) {
      await stampFbrFailure(
        client, session, order,
        "FBR is enabled for this branch but no POS ID is configured — set one in Settings → FBR",
      );
      return { invoice_no: "", status: "failed" };
    }
    const counter = await client.query<{ last_number: number }>(
      `INSERT INTO fbr_counters (tenant_id, branch_id, last_number)
       VALUES ($1, $2, 1)
       ON CONFLICT (tenant_id, branch_id)
       DO UPDATE SET last_number = fbr_counters.last_number + 1
       RETURNING last_number`,
      [session.tenantId, order.branch_id],
    );
    invoiceNo = `${settings.pos_id}-${String(counter.rows[0].last_number).padStart(6, "0")}`;
  }

  const seller = await client.query<{ ntn: string | null }>(
    "SELECT ntn FROM tenant_settings WHERE tenant_id = $1",
    [session.tenantId],
  );
  const payload: FbrPayload = {
    invoice_no: invoiceNo,
    pos_id: settings.pos_id ?? "",
    ntn: seller.rows[0]?.ntn ?? null,
    datetime: order.paid_at ?? new Date().toISOString(),
    total_paisa: order.grand_total_paisa,
    tax_paisa: order.tax_total_paisa,
  };
  const qrPayload = buildQrPayload(payload);
  const result = await submitFbr(settings, payload);
  await client.query(
    `UPDATE orders
        SET fbr_invoice_no = $2, fbr_qr_payload = $3, fbr_status = $4,
            fbr_response = $5, fbr_error = $6, updated_at = now()
      WHERE id = $1`,
    [
      orderId,
      invoiceNo,
      qrPayload,
      result.status,
      JSON.stringify(result.response),
      result.error,
    ],
  );
  await audit(client, session, "fbr.submit", "order", orderId, {
    invoice_no: invoiceNo,
    mode: settings.mode,
    status: result.status,
    error: result.error,
  });
  return { invoice_no: invoiceNo, status: result.status };
}

async function stampFbrFailure(
  client: PoolClient,
  session: SessionClaims,
  order: OrderFbrLite,
  error: string,
): Promise<void> {
  await client.query(
    `UPDATE orders SET fbr_status = 'failed', fbr_error = $2, updated_at = now()
      WHERE id = $1`,
    [order.id, error],
  );
  await audit(client, session, "fbr.submit", "order", order.id, {
    status: "failed",
    error,
  });
}

/** Re-submit a failed invoice (the board's Retry action). The number
 *  never changes; only the verdict can move failed → test|live. */
export async function retryFbrForOrder(
  client: PoolClient,
  session: SessionClaims,
  orderId: string,
): Promise<{ invoice_no: string; status: string } | ApiFailure> {
  const res = await client.query<OrderFbrLite>(
    `SELECT id, branch_id, order_number, grand_total_paisa,
            tax_total_paisa, paid_at::text AS paid_at, fbr_invoice_no, fbr_status
       FROM orders WHERE id = $1`,
    [orderId],
  );
  const order = res.rows[0];
  if (!order) return fail(404, { error: "Order not found" });
  if (!order.fbr_invoice_no) {
    return fail(400, {
      error: "This order has no FBR invoice to retry (FBR was not active when it was paid)",
      code: "NO_FBR_INVOICE",
    });
  }
  if (order.fbr_status !== "failed") {
    return fail(400, {
      error: `This invoice is already submitted (status: ${order.fbr_status})`,
      code: "NOT_FAILED",
    });
  }
  // Clear the verdict so applyFbrForPaidOrder re-submits the SAME
  // number under the CURRENT settings (e.g. after switching modes).
  await client.query(
    "UPDATE orders SET fbr_status = NULL, fbr_error = NULL WHERE id = $1",
    [orderId],
  );
  const out = await applyFbrForPaidOrder(client, session, orderId);
  if (!out) {
    return fail(400, {
      error: "FBR is not enabled for this branch anymore — re-enable it in Settings → FBR to retry",
      code: "FBR_DISABLED",
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// FBR Sales Report — the fiscal register: every invoiced order in scope
// with its number, totals and tax. Its tax total MUST equal the Tax
// Collected report over the same scope whenever every paid order in
// scope was invoiced (the suite asserts exactly that on the fixture
// branch, where FBR is on for every sale).
// ---------------------------------------------------------------------------
export interface FbrSalesReport {
  invoices: {
    order_id: string;
    order_number: number;
    invoice_no: string;
    status: string;
    trading_day: string;
    paid_at: string | null;
    total_paisa: number;
    tax_paisa: number;
  }[];
  totals: { invoices: number; total_paisa: number; tax_paisa: number };
  failed_count: number;
}

export async function fbrSalesReport(
  client: PoolClient,
  f: { from: string | null; to: string | null; branchId: string | null },
): Promise<FbrSalesReport> {
  const values: unknown[] = [];
  const where: string[] = ["o.fbr_invoice_no IS NOT NULL", "o.status = 'paid'"];
  if (f.from) {
    values.push(f.from);
    where.push(`o.trading_day >= $${values.length}::date`);
  }
  if (f.to) {
    values.push(f.to);
    where.push(`o.trading_day <= $${values.length}::date`);
  }
  if (!f.from && !f.to) {
    where.push(
      "o.trading_day = (now() AT TIME ZONE 'Asia/Karachi')::date",
    );
  }
  if (f.branchId) {
    values.push(f.branchId);
    where.push(`o.branch_id = $${values.length}`);
  }
  const rows = await client.query(
    `SELECT o.id AS order_id, o.order_number, o.fbr_invoice_no AS invoice_no,
            o.fbr_status AS status, o.trading_day::text AS trading_day,
            o.paid_at::text AS paid_at, o.grand_total_paisa AS total_paisa,
            o.tax_total_paisa AS tax_paisa
       FROM orders o
      WHERE ${where.join(" AND ")}
      ORDER BY o.fbr_invoice_no`,
    values,
  );
  const invoices = rows.rows.map((r) => ({
    order_id: r.order_id as string,
    order_number: r.order_number as number,
    invoice_no: r.invoice_no as string,
    status: r.status as string,
    trading_day: r.trading_day as string,
    paid_at: (r.paid_at as string | null) ?? null,
    total_paisa: r.total_paisa as number,
    tax_paisa: r.tax_paisa as number,
  }));
  return {
    invoices,
    totals: {
      invoices: invoices.length,
      total_paisa: invoices.reduce((a, i) => a + i.total_paisa, 0),
      tax_paisa: invoices.reduce((a, i) => a + i.tax_paisa, 0),
    },
    failed_count: invoices.filter((i) => i.status === "failed").length,
  };
}
