import { NextResponse } from "next/server";
import QRCode from "qrcode";
import { withTenant } from "@asantech/db";
import { isUuid, notFound, requireSession, unauthorized, requireRestaurantTenant } from "@/lib/api";
import { amountInWords } from "@/lib/amount-words";
import { featureEnabledWithClient } from "@/lib/features";
import { fetchOrderDetail } from "@/lib/till";
import { pickWaiterName } from "@/lib/waiter-logic";
import { resolvePayerId } from "@/lib/receipt-cashier";

// GET /api/till/orders/[id]/receipt — everything the receipt screen (and
// later the print bridge) needs, in one payload. All figures come from
// the order's stored engine output — the receipt can never disagree with
// the till (Guarantee #2). A paid order's status label is "PAID", plainly
// (Guarantee #4); the header/footer and tax-breakdown visibility come
// from the tenant's receipt settings, where the charge names were defined
// once (Guarantee #5).
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Order not found");
  // Public origin for the menu QR: req.url's origin is the app server's own
  // hostname behind the reverse proxy (Next standalone ignores the Host /
  // X-Forwarded-Host headers when absolutizing req.url), so derive the
  // customer-facing origin from the proxy headers, falling back to req.url.
  const fwdHost = req.headers
    .get("x-forwarded-host")
    ?.split(",")[0]
    ?.trim();
  const host = fwdHost || req.headers.get("host");
  const proto =
    req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || "https";
  const origin = host ? `${proto}://${host}` : new URL(req.url).origin;

  const receipt = await withTenant(session.tenantId, async (client) => {
    const order = await fetchOrderDetail(client, id);
    if (!order) return null;

    const tenant = await client.query<{ name: string; slug: string }>(
      "SELECT name, slug FROM tenants WHERE id = $1",
      [session.tenantId],
    );
    const branch = await client.query<{
      name: string; address: string | null; phone: string | null;
    }>("SELECT name, address, phone FROM branches WHERE id = $1", [order.branch_id]);
    const settings = await client.query(
      `SELECT currency_code, currency_symbol, receipt_header, receipt_footer,
              receipt_show_tax_breakdown, receipt_show_qr, receipt_paper_width_mm,
              receipt_language,
              receipt_paper, receipt_logo_url, receipt_logo_width_px,
              receipt_logo_align, receipt_logo_border,
              receipt_show_amount_words, receipt_show_menu_qr,
              receipt_show_token
         FROM tenant_settings`,
    );
    // Schema 018: each line also carries the item's CURRENT Urdu name
    // (the name snapshots stay the source for English — the receipt can
    // never disagree with what was sold). Deleted items and items with
    // no Urdu name resolve to null and print English in every mode.
    const orderItems = order.items as Record<string, unknown>[];
    const menuItemIds = [
      ...new Set(
        orderItems
          .map((i) => i.item_id)
          .filter((v): v is string => typeof v === "string" && v.length > 0),
      ),
    ];
    const urduNames = new Map<string, string | null>();
    if (menuItemIds.length > 0) {
      const named = await client.query<{ id: string; name_ur: string | null }>(
        "SELECT id, name_ur FROM menu_items WHERE id = ANY($1::uuid[])",
        [menuItemIds],
      );
      for (const r of named.rows) urduNames.set(r.id, r.name_ur);
    }
    // The order's CREATOR — used ONLY for the waiter fallback
    // below, never as the cashier.
    const creator = await client.query<{ full_name: string; role_name: string | null }>(
      `SELECT u.full_name, lower(r.name) AS role_name
         FROM users u LEFT JOIN roles r ON r.id = u.role_id
        WHERE u.id = $1`,
      [order.created_by],
    );
    // The CASHIER is the person who TOOK the payment (owner order,
    // Oct 25 2026 — "apny hisb sy" mandate): the created_by of the
    // FIRST payment row (fetchOrderDetail orders payments by
    // created_at; the pay route, the offline sync and the self-order
    // confirm all stamp created_by = the paying actor). The order's
    // creator is NEVER the cashier — a waiter-created order's
    // receipt must not read "Cashier: <waiter>". An unpaid order has
    // no cashier yet, and a payer whose user row is gone resolves to
    // null — the renderers hide the Cashier line rather than print
    // a wrong name.
    const payerId = resolvePayerId(
      order.payments as { created_by?: unknown }[],
    );
    let payerName: string | null = null;
    if (payerId) {
      const payer = await client.query<{ full_name: string }>(
        "SELECT full_name FROM users WHERE id = $1",
        [payerId],
      );
      payerName = payer.rows[0]?.full_name ?? null;
    }
    // Waiter attribution (owner order, Oct 24 2026): the picked
    // waiter first (order_context.waiter_user_id), else the creator
    // when the creator is a waiter — lib/waiter-logic
    // pickWaiterName. A removed picked waiter resolves to null
    // and the creator fallback still applies.
    let pickedWaiterName: string | null = null;
    const pickedWaiterId = (
      order.order_context as { waiter_user_id?: string } | null
    )?.waiter_user_id;
    if (typeof pickedWaiterId === "string" && pickedWaiterId.length > 0) {
      const picked = await client.query<{ full_name: string }>(
        "SELECT full_name FROM users WHERE id = $1",
        [pickedWaiterId],
      );
      pickedWaiterName = picked.rows[0]?.full_name ?? null;
    }
    let tableName: string | null = null;
    if (order.table_id) {
      const table = await client.query<{ name: string }>(
        "SELECT name FROM dining_tables WHERE id = $1",
        [order.table_id],
      );
      tableName = table.rows[0]?.name ?? null;
    }
    let discountReason: string | null = null;
    if (order.discount_reason_id) {
      const reason = await client.query<{ name: string }>(
        "SELECT name FROM discount_reasons WHERE id = $1",
        [order.discount_reason_id],
      );
      discountReason = reason.rows[0]?.name ?? null;
    }

    const s = settings.rows[0] ?? {};
    // Phase 9 (M13) FBR: when the order carries a fiscal invoice, the
    // receipt shows the FBR invoice number and renders the QR from the
    // STORED payload at read time (no image is ever stored). A test-mode
    // invoice is stamped TEST — it must never look like a live filing.
    let fbr: {
      invoice_no: string; status: string; qr_svg: string; payload: string;
    } | null = null;
    if (order.fbr_invoice_no && order.fbr_qr_payload) {
      const qr_svg = await QRCode.toString(String(order.fbr_qr_payload), {
        type: "svg",
        margin: 1,
        width: 120,
      });
      fbr = {
        invoice_no: String(order.fbr_invoice_no),
        status: String(order.fbr_status ?? ""),
        qr_svg,
        payload: String(order.fbr_qr_payload),
      };
    }
    const payments = (order.payments as Record<string, unknown>[]).map((p) => ({
      method: p.method_name_snapshot,
      type: p.method_type_snapshot,
      amount_paisa: p.amount_paisa,
      tendered_paisa: p.tendered_paisa,
      change_paisa: p.change_paisa,
    }));
    const changeTotal = payments.reduce(
      (a, p) => a + (p.change_paisa as number),
      0,
    );

    // Invoice Studio (027): the opt-in receipt extras. Each element is
    // computed ONLY when its tenant toggle is on — and the menu QR
    // additionally only while the online-store feature is enabled for
    // the tenant — so a tenant who never opens the studio receives
    // exactly the pre-027 payload values (nulls / "80" / false) and
    // their printed receipt does not change by a single character.
    const studioPaper =
      (s.receipt_paper as string | undefined) ??
      (s.receipt_paper_width_mm === 58 ? "58" : "80");
    const studioLogo = s.receipt_logo_url
      ? {
          url: s.receipt_logo_url as string,
          width_px: (s.receipt_logo_width_px as number | undefined) ?? 120,
          align: (s.receipt_logo_align as string | undefined) ?? "center",
          border: (s.receipt_logo_border as boolean | undefined) ?? false,
        }
      : null;
    const amountWords = s.receipt_show_amount_words
      ? amountInWords(order.grand_total_paisa as number)
      : null;
    let menuQrSvg: string | null = null;
    if (s.receipt_show_menu_qr && tenant.rows[0]?.slug) {
      const storeOn = await featureEnabledWithClient(
        client,
        session.tenantId,
        "online_store",
      );
      if (storeOn) {
        menuQrSvg = await QRCode.toString(
          `${origin}/store/${tenant.rows[0].slug}`,
          { type: "svg", margin: 1, width: 120 },
        );
      }
    }

    return {
      tenant_name: tenant.rows[0]?.name ?? "",
      branch_name: branch.rows[0]?.name ?? "",
      branch_address: branch.rows[0]?.address ?? null,
      branch_phone: branch.rows[0]?.phone ?? null,
      header: s.receipt_header ?? null,
      footer: s.receipt_footer ?? null,
      currency_code: s.currency_code ?? "PKR",
      currency_symbol: s.currency_symbol ?? "Rs",
      paper_width_mm: s.receipt_paper_width_mm ?? 80,
      receipt_language: s.receipt_language ?? "english",
      show_tax_breakdown: s.receipt_show_tax_breakdown ?? true,
      // Invoice Studio (027), additive — ReceiptView renders each only
      // when set; paper_width_mm above stays the SLIP width (58/80)
      // the pre-bill relies on, `paper` is the customer receipt's own.
      paper: studioPaper,
      logo: studioLogo,
      amount_words: amountWords,
      show_token: (s.receipt_show_token as boolean | undefined) ?? false,
      token_no: (order.token_no as number | null | undefined) ?? null,
      menu_qr_svg: menuQrSvg,
      order_number: order.order_number,
      trading_day: order.trading_day,
      type: order.type,
      table_name: tableName,
      status: order.status,
      status_label: String(order.status).toUpperCase(),
      cashier_name: payerName,
      // Waiter attribution (owner order, Oct 24 2026): picked
      // waiter first, else the creator when the creator is a
      // waiter. Both the pre-bill (PreBillSlip) and the paid
      // receipt (ReceiptView + receiptHtml) render this line
      // whenever it is set — and never a blank line when null.
      waiter_name: pickWaiterName(
        pickedWaiterName,
        creator.rows[0]?.full_name ?? null,
        creator.rows[0]?.role_name === "waiter",
      ),
      // Staff self orders (052): the reprint carries whose self order
      // this was — the payment row below already shows the salary-
      // deduction tender name.
      staff_self_name:
        (order.staff_self_name as string | null | undefined) ?? null,
      self_status:
        (order.self_status as string | null | undefined) ?? null,
      created_at: order.created_at,
      paid_at: order.paid_at,
      lines: orderItems.map((i) => ({
        name: i.name_snapshot,
        name_ur:
          typeof i.item_id === "string"
            ? (urduNames.get(i.item_id) ?? null)
            : null,
        variant: i.variant_name_snapshot,
        addons: i.addons,
        qty: i.qty,
        unit_price_paisa: i.unit_price_paisa,
        line_discount_paisa: i.line_discount_paisa,
        line_total_paisa: i.line_total_paisa,
        tax_rate_percent: i.tax_rate_percent,
        tax_paisa: i.tax_paisa,
        kot_round: i.kot_round,
      })),
      subtotal_paisa: order.subtotal_paisa,
      discount: order.discount_total_paisa
        ? {
            name: order.discount_name,
            reason: discountReason,
            amount_paisa: order.discount_total_paisa,
          }
        : null,
      service_charges: order.service_breakdown,
      // Schema 044: the per-bill overrides stored on the order
      // (pg numeric → number; null when the defaults ruled, which
      // is every pre-044 and every non-Desi order).
      service_percent_override:
        order.service_percent_override != null
          ? Number(order.service_percent_override)
          : null,
      tax_percent_override:
        order.tax_percent_override != null
          ? Number(order.tax_percent_override)
          : null,
      tax_breakdown: s.receipt_show_tax_breakdown === false ? null : order.tax_breakdown,
      tax_total_paisa: order.tax_total_paisa,
      grand_total_paisa: order.grand_total_paisa,
      // Delivery (Phase 6): the rider works from this printout — the
      // fee line, the snapshotted address and the customer's phone
      // ride along. fetchOrderDetail already carries all three.
      delivery_fee_paisa: order.delivery_fee_paisa ?? 0,
      delivery_address: order.delivery_address ?? null,
      customer: order.customer
        ? { name: order.customer.name, phone: order.customer.phone }
        : null,
      payments,
      change_paisa: changeTotal,
      fbr,
    };
  });
  if (!receipt) return notFound("Order not found");
  return NextResponse.json({ receipt });
}
