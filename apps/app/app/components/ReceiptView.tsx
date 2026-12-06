"use client";

// The receipt screen — shown after every payment (Guarantee #10: a paid
// sale always ends with paid + change in front of the cashier) and when a
// paid order is re-opened from the day list. Everything rendered here
// comes from GET /api/till/orders/[id]/receipt, i.e. from the order's
// stored engine output; this component computes nothing.
import type { ReceiptData } from "@/lib/client";
import { formatPaisa } from "@/lib/money";

/** Schema 044: an applied percent as the receipt shows it — "8",
 *  "12.5" (no trailing zeros, no forced decimals). */
function pctText(v: number): string {
  return String(Math.round(v * 1000) / 1000);
}

/** The service-charge label for one stored breakdown entry: the
 *  charge name, plus the applied percent when the order carries
 *  one (only Desi-till override orders store rate_percent — every
 *  other order's label is exactly the historic name). */
function serviceChargeLabel(c: { name: string; rate_percent?: number }): string {
  return c.rate_percent != null ? `${c.name} (${pctText(c.rate_percent)}%)` : c.name;
}


// The receipt paper itself — the exact slip the print stylesheet
// isolates (.receipt-print), shared by the till's receipt screen and
// the Orders drawer reprint. It renders ONLY the order's stored
// engine output (GET /api/till/orders/[id]/receipt): a reprint shows
// the stored FBR invoice number and the stored figures, and reading
// them can never allocate a new invoice number.
export function ReceiptSlip({ receipt }: { receipt: ReceiptData }) {
  // Invoice Studio (027): the customer paper choice. Payloads from
  // before 027 have no `paper` — they fall back to the slip width,
  // which is exactly what the old code did. "80" (the default) adds
  // NO paper-* class and NO new element: the default receipt's DOM is
  // unchanged. Non-default papers opt into a named print page via
  // globals.css (@page receipt-58 / receipt-112 / receipt-a4).
  const paper =
    receipt.paper ?? (receipt.paper_width_mm === 58 ? "58" : "80");
  const width =
    paper === "58"
      ? "max-w-[260px]"
      : paper === "112"
        ? "max-w-[430px]"
        : paper === "a4"
          ? "max-w-[820px]"
          : "max-w-[340px]";
  const pageCls =
    paper === "58"
      ? "paper-58"
      : paper === "112"
        ? "paper-112"
        : paper === "a4"
          ? "paper-a4"
          : "";
  // The A4 paper renders a proper office-invoice layout (A4InvoiceBody
  // below) instead of the thermal slip; every other paper keeps the
  // thermal body — with the studio elements rendered only when the
  // payload carries them.
  const slipCls =
    paper === "a4"
      ? `receipt-print paper-a4 mx-auto ${width} rounded-sm bg-white p-8 font-sans text-[13px] leading-6 text-neutral-900 shadow-2xl shadow-black/40`
      : `receipt-print ${pageCls} mx-auto ${width} rounded-sm bg-white p-5 font-mono text-[13px] leading-5 text-neutral-900 shadow-2xl shadow-black/40`;
  // Schema 018: receipt language for item names. "english" (the
  // default, and every pre-018 payload) renders EXACTLY as before —
  // the Urdu branches below only fire in urdu/both mode for items
  // that actually carry an Urdu name.
  const lang = receipt.receipt_language ?? "english";
  // Schema 014: tax that was already inside the prices must not read
  // as an added charge — the amount still shows (FBR/reports need it),
  // labelled as included. Older orders have no included_paisa at all.
  const includedTaxPaisa = (receipt.tax_breakdown ?? []).reduce(
    (a, g) => a + (g.included_paisa ?? 0),
    0,
  );
  const baseTaxLabel =
    includedTaxPaisa > 0 && includedTaxPaisa >= receipt.tax_total_paisa
      ? "Tax (included)"
      : includedTaxPaisa > 0
        ? "Tax (part included)"
        : "Tax";
  // Schema 044: an order rung with a per-bill tax override names the
  // applied rate on its tax row ("Tax (18%)", "Tax (included, 10%)")
  // — read from the stored order, so a reprint matches the original.
  const taxLabel =
    receipt.tax_percent_override != null
      ? baseTaxLabel === "Tax"
        ? `Tax (${pctText(receipt.tax_percent_override)}%)`
        : `${baseTaxLabel.slice(0, -1)}, ${pctText(receipt.tax_percent_override)}%)`
      : baseTaxLabel;
  return (
      <div className={slipCls}>
        {paper === "a4" ? (
          <A4InvoiceBody receipt={receipt} taxLabel={taxLabel} />
        ) : (
          <>
        {receipt.logo && (
          <div
            className={
              receipt.logo.align === "left"
                ? "mb-2 text-left"
                : receipt.logo.align === "right"
                  ? "mb-2 text-right"
                  : "mb-2 text-center"
            }
          >
            <img
              src={receipt.logo.url}
              alt=""
              style={{ width: `${receipt.logo.width_px}px` }}
              className={`inline-block max-w-full ${
                receipt.logo.border
                  ? "rounded border border-neutral-400 p-1"
                  : ""
              }`}
            />
          </div>
        )}
        <div className="text-center">
          <p className="text-base font-bold">{receipt.tenant_name}</p>
          <p>{receipt.branch_name}</p>
          {receipt.branch_address && <p className="text-xs">{receipt.branch_address}</p>}
          {receipt.branch_phone && <p className="text-xs">{receipt.branch_phone}</p>}
          {receipt.header && <p className="mt-1 whitespace-pre-line text-xs">{receipt.header}</p>}
        </div>
        <div className="my-3 border-t border-dashed" />
        {/* Owner, Oct 25, 2026 — the daily order sequence never
            shows on a customer document: a customer reading "#1" or
            "#347" learns how many orders the day has done. The
            number stays internal — KDS screen, Orders board, order
            detail, records, APIs — and appears on NO printed slip.
            Only a label renders here — e.g. an offline receipt's
            "OFFLINE · QUEUED". */}
        {receipt.order_label && (
          <div className="flex justify-between">
            <span>Order</span>
            <span className="text-base font-bold">{receipt.order_label}</span>
          </div>
        )}
        <div className="flex justify-between text-xs">
          <span>{receipt.type === "dine_in" ? "Dine-in" : receipt.type === "delivery" ? "🛵 Delivery" : receipt.type === "service" ? "🛎 Service" : receipt.type === "drive_thru" ? "🚗 Drive-Thru" : "Takeaway"}{receipt.table_name ? ` · Table ${receipt.table_name}` : ""}</span>
          <span>{new Date(receipt.created_at).toLocaleString("en-PK")}</span>
        </div>
        {receipt.cashier_name && (
          <div className="flex justify-between text-xs">
            <span>Cashier</span>
            <span>{receipt.cashier_name}</span>
          </div>
        )}
        {receipt.waiter_name && (
          <div className="flex justify-between text-xs font-bold">
            <span>Waiter</span>
            <span>{receipt.waiter_name}</span>
          </div>
        )}
        {receipt.staff_self_name && (
          <div className="flex justify-between text-xs font-bold">
            <span>Self order</span>
            <span>{receipt.staff_self_name}</span>
          </div>
        )}
        {receipt.type === "delivery" && (
          <>
            {receipt.customer && (
              <div className="flex justify-between text-xs">
                <span>Customer</span>
                <span>{receipt.customer.name} · {receipt.customer.phone}</span>
              </div>
            )}
            {receipt.delivery_address && (
              <div className="mt-1 text-xs">
                <span>📍 Deliver to: </span>
                <span className="font-bold">{receipt.delivery_address}</span>
              </div>
            )}
          </>
        )}
        <div className="my-3 border-t border-dashed" />
        {receipt.lines.map((line, i) => {
          const urduName = line.name_ur?.trim() ? line.name_ur : null;
          const urduPrimary = lang === "urdu" && urduName !== null;
          const urduSub = lang === "both" && urduName !== null;
          return (
          <div key={i} className="mb-1">
            <div className="flex justify-between">
              <span>
                {urduPrimary ? (
                  <>
                    {line.qty} ×{" "}
                    <span dir="rtl" className="urdu-name">{urduName}</span>
                    {line.variant ? ` (${line.variant})` : ""}
                  </>
                ) : (
                  <>
                    {line.qty} × {line.name}
                    {line.variant ? ` (${line.variant})` : ""}
                  </>
                )}
              </span>
              <span>{formatPaisa(line.line_total_paisa, "")}</span>
            </div>
            {urduSub && (
              <div dir="rtl" className="urdu-name pr-1 text-right text-xs text-neutral-700">
                {urduName}
              </div>
            )}
            {line.addons
              .filter((a) => !a.deal_component)
              .map((a, j) => (
                <div key={j} className="flex justify-between pl-4 text-xs text-neutral-600">
                  <span>+ {a.qty} × {a.name}</span>
                  <span>{formatPaisa(a.price_paisa * a.qty, "")}</span>
                </div>
              ))}
            {line.addons.some((a) => a.deal_component) && (
              <div className="pl-4 text-xs text-neutral-500">
                includes: {line.addons.filter((a) => a.deal_component).map((a) => `${a.qty} × ${a.name}`).join(", ")}
              </div>
            )}
            {line.line_discount_paisa > 0 && (
              <div className="flex justify-between pl-4 text-xs text-neutral-600">
                <span>line discount</span>
                <span>−{formatPaisa(line.line_discount_paisa, "")}</span>
              </div>
            )}
          </div>
          );
        })}
        <div className="my-3 border-t border-dashed" />
        <div className="flex justify-between">
          <span>Subtotal</span>
          <span>{formatPaisa(receipt.subtotal_paisa, "")}</span>
        </div>
        {receipt.discount && (
          <div className="flex justify-between">
            <span>
              Discount{receipt.discount.name ? ` (${receipt.discount.name})` : ""}
              {receipt.discount.reason ? ` — ${receipt.discount.reason}` : ""}
            </span>
            <span>−{formatPaisa(receipt.discount.amount_paisa, "")}</span>
          </div>
        )}
        {receipt.service_charges.map((c, i) => (
          <div key={i} className="flex justify-between">
            <span>{serviceChargeLabel(c)}</span>
            <span>{formatPaisa(c.amount_paisa, "")}</span>
          </div>
        ))}
        {receipt.type === "delivery" && (
          <div className="flex justify-between">
            <span>Delivery fee</span>
            <span>
              {(receipt.delivery_fee_paisa ?? 0) > 0
                ? formatPaisa(receipt.delivery_fee_paisa ?? 0, "")
                : "FREE"}
            </span>
          </div>
        )}
        <div className="flex justify-between">
          <span>{taxLabel}</span>
          <span>{formatPaisa(receipt.tax_total_paisa, "")}</span>
        </div>
        {receipt.show_tax_breakdown && receipt.tax_breakdown && (
          <div className="pl-4 text-xs text-neutral-600">
            {receipt.tax_breakdown.map((g, i) => (
              <div key={i} className="flex justify-between">
                <span>{g.rate_percent}% on {formatPaisa(g.taxable_paisa, "")}</span>
                <span>{formatPaisa(g.tax_paisa, "")}</span>
              </div>
            ))}
          </div>
        )}
        <div className="my-2 border-t border-double" />
        <div className="flex justify-between text-base font-bold">
          <span>TOTAL</span>
          <span>{formatPaisa(receipt.grand_total_paisa, receipt.currency_symbol)}</span>
        </div>
        {receipt.amount_words && (
          <p className="mt-1 text-[11px] uppercase leading-4 text-neutral-700">
            Amount in words: {receipt.amount_words}
          </p>
        )}
        <div className="my-3 border-t border-dashed" />
        {receipt.payments.map((p, i) => (
          <div key={i} className="flex justify-between">
            <span>{p.method}</span>
            <span>{formatPaisa(p.amount_paisa, "")}</span>
          </div>
        ))}
        {receipt.payments.map(
          (p, i) =>
            p.tendered_paisa > p.amount_paisa && (
              <div key={`t${i}`} className="flex justify-between text-xs text-neutral-600">
                <span>tendered ({p.method})</span>
                <span>{formatPaisa(p.tendered_paisa, "")}</span>
              </div>
            ),
        )}
        {receipt.change_paisa > 0 && (
          <div className="flex justify-between font-bold">
            <span>CHANGE</span>
            <span>{formatPaisa(receipt.change_paisa, "")}</span>
          </div>
        )}
        <div className="mt-3 text-center">
          <span
            className={`inline-block rounded px-3 py-1 text-sm font-bold tracking-widest ${
              receipt.status === "paid"
                ? "bg-emerald-100 text-emerald-800"
                : "bg-neutral-200 text-neutral-700"
            }`}
          >
            {receipt.status_label}
          </span>
        </div>
        {receipt.fbr && (
          <div className="mt-3 border-t border-dashed pt-3 text-center">
            <p className="text-xs">FBR Invoice #</p>
            <p className="text-sm font-bold">{receipt.fbr.invoice_no}</p>
            {receipt.fbr.status === "test" && (
              <p className="mt-1 inline-block rounded bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                FBR TEST MODE — not a live filing
              </p>
            )}
            <div
              className="mx-auto mt-2 w-[120px]"
              // The QR SVG is generated server-side from the stored
              // payload by the `qrcode` package — no user markup in it.
              dangerouslySetInnerHTML={{ __html: receipt.fbr.qr_svg }}
            />
          </div>
        )}
        {receipt.footer && (
          <p className="mt-3 whitespace-pre-line text-center text-xs">{receipt.footer}</p>
        )}
        {receipt.menu_qr_svg && (
          <div className="mt-3 text-center">
            <div
              className="mx-auto w-[110px]"
              // Server-generated SVG from the tenant's own storefront
              // URL by the `qrcode` package — no user markup in it.
              dangerouslySetInnerHTML={{ __html: receipt.menu_qr_svg }}
            />
            <p className="mt-1 text-[11px] font-bold tracking-wide">
              MENU — scan to order
            </p>
          </div>
        )}
        {receipt.show_token && receipt.token_no != null && (
          <div className="mt-3 border-t border-dashed pt-2 text-center">
            <p className="text-[11px] tracking-widest text-neutral-600">
              TOKEN NO.
            </p>
            <p className="text-3xl font-extrabold leading-8">
              {receipt.token_no}
            </p>
          </div>
        )}
          </>
        )}
      </div>
  );
}

export default function ReceiptView({
  receipt,
  onNewSale,
  onRefund,
  onPrint,
  onKitchenCopy,
}: {
  receipt: ReceiptData;
  onNewSale: () => void;
  onRefund?: () => void;
  /** Print handler override (paper-kitchen-print: QZ Tray routes
   *  the receipt to the cashier printer). Absent = browser print. */
  onPrint?: () => void;
  /** Kitchen print logic — the receipt view carries both
   *  destinations: Print prints THIS receipt; Kitchen Copy presents
   *  the order's kitchen slip as its own document. The host passes
   *  this only where the kitchen works from paper. */
  onKitchenCopy?: () => void;
}) {
  const paper =
    receipt.paper ?? (receipt.paper_width_mm === 58 ? "58" : "80");
  return (
    <div className={`mx-auto w-full p-6 ${paper === "a4" ? "max-w-4xl" : "max-w-xl"}`}>
      <div className="no-print mb-1 flex items-center justify-between">
        <h1 className="text-lg font-semibold">
          Order {receipt.order_label ?? `#${receipt.order_number}`} — {receipt.status_label}
        </h1>
        <div className="flex gap-2">
          <button
            onClick={() => (onPrint ? onPrint() : window.print())}
            className="rounded-xl border border-line bg-panel px-3.5 py-2 text-sm font-medium text-ink2 transition hover:border-line2 hover:bg-raised hover:text-ink"
          >
            Print
          </button>
          {onKitchenCopy && (
            <button
              onClick={onKitchenCopy}
              className="rounded-xl border border-line bg-panel px-3.5 py-2 text-sm font-medium text-ink2 transition hover:border-line2 hover:bg-raised hover:text-ink"
            >
              Kitchen Copy
            </button>
          )}
          {receipt.status === "paid" && onRefund && (
            <button
              onClick={onRefund}
              className="rounded-xl border border-red-500/30 bg-panel px-3.5 py-2 text-sm font-medium text-red-300 transition hover:bg-red-500/10"
            >
              Refund
            </button>
          )}
          <button
            onClick={onNewSale}
            className="rounded-xl bg-[var(--brand-solid-600)] px-4 py-2 text-sm font-medium text-white shadow-lg brand-sel-shadow transition hover:bg-[var(--brand-solid-500)]"
          >
            New sale
          </button>
        </div>
      </div>
      {/* Print-logic perfection (Oct 23, 2026): the same one-line
          statement every slip overlay carries — Print sends this
          receipt alone to the cashier printer; a kitchen copy is
          never attached to a paid slip, it is the separate
          Kitchen Copy tap above. */}
      <p className="no-print mb-4 text-sm font-medium text-muted">
        Print sends 1 slip: Receipt → cashier printer
      </p>
      <ReceiptSlip receipt={receipt} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// A4 invoice body (Invoice Studio, 027) — the SAME stored order rendered
// as an office invoice for the receipt_paper = 'a4' tenants: a real items
// table and a totals column instead of the thermal slip's stacked rows.
// Every figure still comes from the receipt payload untouched; the
// studio extras (logo, words, menu QR, token) honour the same toggles
// as the thermal body, and the FBR block prints exactly as it does on
// the slip — going A4 never drops the fiscal record.
function A4InvoiceBody({
  receipt,
  taxLabel,
}: {
  receipt: ReceiptData;
  taxLabel: string;
}) {
  const lang = receipt.receipt_language ?? "english";
  return (
    <div>
      <div className="flex items-start justify-between gap-6 border-b-2 border-neutral-900 pb-4">
        <div>
          {receipt.logo && (
            <img
              src={receipt.logo.url}
              alt=""
              style={{ width: `${receipt.logo.width_px}px` }}
              className={`mb-2 max-w-full ${
                receipt.logo.border
                  ? "rounded border border-neutral-400 p-1"
                  : ""
              }`}
            />
          )}
          <p className="text-2xl font-bold tracking-tight">
            {receipt.tenant_name}
          </p>
          <p className="font-semibold">{receipt.branch_name}</p>
          {receipt.branch_address && <p>{receipt.branch_address}</p>}
          {receipt.branch_phone && <p>{receipt.branch_phone}</p>}
          {receipt.header && (
            <p className="mt-1 whitespace-pre-line text-xs text-neutral-600">
              {receipt.header}
            </p>
          )}
        </div>
        <div className="text-right">
          <p className="text-xl font-extrabold tracking-widest">INVOICE</p>
          <div className="mt-2 space-y-0.5 text-xs">
            {/* Owner, Oct 25, 2026 — no daily order sequence on the
                customer invoice (see the receipt header above). */}
            {receipt.order_label && (
              <p>
                Order: <span className="font-bold">{receipt.order_label}</span>
              </p>
            )}
            <p>{new Date(receipt.created_at).toLocaleString("en-PK")}</p>
            <p>
              {receipt.type === "dine_in"
                ? "Dine-in"
                : receipt.type === "delivery"
                  ? "Delivery"
                  : "Takeaway"}
              {receipt.table_name ? ` · Table ${receipt.table_name}` : ""}
            </p>
            {receipt.cashier_name && (
              <p>Cashier: {receipt.cashier_name}</p>
            )}
            {receipt.staff_self_name && (
              <p className="font-bold">Self order — {receipt.staff_self_name}</p>
            )}
            {receipt.show_token && receipt.token_no != null && (
              <p>
                Token No.:{" "}
                <span className="text-base font-extrabold">
                  {receipt.token_no}
                </span>
              </p>
            )}
          </div>
        </div>
      </div>

      {receipt.type === "delivery" && (receipt.customer || receipt.delivery_address) && (
        <div className="mt-3 text-xs">
          {receipt.customer && (
            <p>
              Customer: {receipt.customer.name} · {receipt.customer.phone}
            </p>
          )}
          {receipt.delivery_address && (
            <p>Deliver to: {receipt.delivery_address}</p>
          )}
        </div>
      )}

      <table className="mt-4 w-full border-collapse">
        <thead>
          <tr className="border-y border-neutral-900 text-left text-xs uppercase tracking-wide">
            <th className="py-1.5 pr-2 font-bold">#</th>
            <th className="py-1.5 pr-2 font-bold">Item</th>
            <th className="py-1.5 pr-2 text-right font-bold">Qty</th>
            <th className="py-1.5 pr-2 text-right font-bold">Rate</th>
            <th className="py-1.5 text-right font-bold">Amount</th>
          </tr>
        </thead>
        <tbody>
          {receipt.lines.map((line, i) => {
            const urduName = line.name_ur?.trim() ? line.name_ur : null;
            const urduPrimary = lang === "urdu" && urduName !== null;
            const urduSub = lang === "both" && urduName !== null;
            return (
              <tr key={i} className="border-b border-neutral-200 align-top">
                <td className="py-1.5 pr-2">{i + 1}</td>
                <td className="py-1.5 pr-2">
                  {urduPrimary ? (
                    <>
                      <span dir="rtl" className="urdu-name">{urduName}</span>
                      {line.variant ? ` (${line.variant})` : ""}
                    </>
                  ) : (
                    <>
                      {line.name}
                      {line.variant ? ` (${line.variant})` : ""}
                    </>
                  )}
                  {urduSub && (
                    <span dir="rtl" className="urdu-name block text-xs text-neutral-700">
                      {urduName}
                    </span>
                  )}
                  {line.addons
                    .filter((a) => !a.deal_component)
                    .map((a, j) => (
                      <span key={j} className="block pl-3 text-xs text-neutral-600">
                        + {a.qty} × {a.name} ({formatPaisa(a.price_paisa * a.qty, "")})
                      </span>
                    ))}
                  {line.addons.some((a) => a.deal_component) && (
                    <span className="block pl-3 text-xs text-neutral-500">
                      includes: {line.addons.filter((a) => a.deal_component).map((a) => `${a.qty} × ${a.name}`).join(", ")}
                    </span>
                  )}
                  {line.line_discount_paisa > 0 && (
                    <span className="block pl-3 text-xs text-neutral-600">
                      line discount −{formatPaisa(line.line_discount_paisa, "")}
                    </span>
                  )}
                </td>
                <td className="py-1.5 pr-2 text-right">{line.qty}</td>
                <td className="py-1.5 pr-2 text-right">
                  {formatPaisa(line.unit_price_paisa, "")}
                </td>
                <td className="py-1.5 text-right font-semibold">
                  {formatPaisa(line.line_total_paisa, "")}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <div className="mt-4 flex justify-end">
        <div className="w-72 space-y-1">
          <div className="flex justify-between">
            <span>Subtotal</span>
            <span>{formatPaisa(receipt.subtotal_paisa, "")}</span>
          </div>
          {receipt.discount && (
            <div className="flex justify-between">
              <span>
                Discount{receipt.discount.name ? ` (${receipt.discount.name})` : ""}
                {receipt.discount.reason ? ` — ${receipt.discount.reason}` : ""}
              </span>
              <span>−{formatPaisa(receipt.discount.amount_paisa, "")}</span>
            </div>
          )}
          {receipt.service_charges.map((c, i) => (
            <div key={i} className="flex justify-between">
              <span>{serviceChargeLabel(c)}</span>
              <span>{formatPaisa(c.amount_paisa, "")}</span>
            </div>
          ))}
          {receipt.type === "delivery" && (
            <div className="flex justify-between">
              <span>Delivery fee</span>
              <span>
                {(receipt.delivery_fee_paisa ?? 0) > 0
                  ? formatPaisa(receipt.delivery_fee_paisa ?? 0, "")
                  : "FREE"}
              </span>
            </div>
          )}
          <div className="flex justify-between">
            <span>{taxLabel}</span>
            <span>{formatPaisa(receipt.tax_total_paisa, "")}</span>
          </div>
          {receipt.show_tax_breakdown && receipt.tax_breakdown && (
            <div className="pl-3 text-xs text-neutral-600">
              {receipt.tax_breakdown.map((g, i) => (
                <div key={i} className="flex justify-between">
                  <span>{g.rate_percent}% on {formatPaisa(g.taxable_paisa, "")}</span>
                  <span>{formatPaisa(g.tax_paisa, "")}</span>
                </div>
              ))}
            </div>
          )}
          <div className="flex justify-between border-t-2 border-neutral-900 pt-1.5 text-base font-bold">
            <span>TOTAL</span>
            <span>{formatPaisa(receipt.grand_total_paisa, receipt.currency_symbol)}</span>
          </div>
        </div>
      </div>

      {receipt.amount_words && (
        <p className="mt-3 text-[11px] uppercase leading-4 text-neutral-700">
          Amount in words: {receipt.amount_words}
        </p>
      )}

      <div className="mt-4 border-t border-dashed pt-3">
        {receipt.payments.map((p, i) => (
          <div key={i} className="flex justify-between">
            <span>{p.method}</span>
            <span>{formatPaisa(p.amount_paisa, "")}</span>
          </div>
        ))}
        {receipt.payments.map(
          (p, i) =>
            p.tendered_paisa > p.amount_paisa && (
              <div key={`t${i}`} className="flex justify-between text-xs text-neutral-600">
                <span>tendered ({p.method})</span>
                <span>{formatPaisa(p.tendered_paisa, "")}</span>
              </div>
            ),
        )}
        {receipt.change_paisa > 0 && (
          <div className="flex justify-between font-bold">
            <span>CHANGE</span>
            <span>{formatPaisa(receipt.change_paisa, "")}</span>
          </div>
        )}
        <p className="mt-2">
          <span
            className={`inline-block rounded px-3 py-1 text-sm font-bold tracking-widest ${
              receipt.status === "paid"
                ? "bg-emerald-100 text-emerald-800"
                : "bg-neutral-200 text-neutral-700"
            }`}
          >
            {receipt.status_label}
          </span>
        </p>
      </div>

      {receipt.fbr && (
        <div className="mt-4 flex items-start gap-4 border-t border-dashed pt-3">
          <div>
            <p className="text-xs">FBR Invoice #</p>
            <p className="text-sm font-bold">{receipt.fbr.invoice_no}</p>
            {receipt.fbr.status === "test" && (
              <p className="mt-1 inline-block rounded bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                FBR TEST MODE — not a live filing
              </p>
            )}
          </div>
          <div
            className="w-[120px]"
            dangerouslySetInnerHTML={{ __html: receipt.fbr.qr_svg }}
          />
        </div>
      )}

      {receipt.footer && (
        <p className="mt-4 whitespace-pre-line text-center text-xs">
          {receipt.footer}
        </p>
      )}
      {receipt.menu_qr_svg && (
        <div className="mt-3 text-center">
          <div
            className="mx-auto w-[110px]"
            dangerouslySetInnerHTML={{ __html: receipt.menu_qr_svg }}
          />
          <p className="mt-1 text-[11px] font-bold tracking-wide">
            MENU — scan to order
          </p>
        </div>
      )}
    </div>
  );
}
