// Retail FBR store-and-forward machinery (Wave 3 i2, migration 067)
// — BUILT BUT INACTIVE. Pure shaping only; no DB, no network, no
// server imports.
//
// =====================================================================
// ABSOLUTE HONESTY RULE (the 040 precedent): there are NO FBR
// credentials for retail in this build. There is deliberately NO
// credential field and NO endpoint anywhere in the codebase, and NO
// code path may transmit anything to FBR or claim an invoice was
// submitted or verified. The activation switch below is HARD-OFF:
// FBR_TRANSMISSION_ACTIVE is a compile-time constant `false`, not a
// setting, not an env var — the fbr_enabled tenant setting (040)
// records owner intent only and can NOT flip it. Only a future
// credentialled build may change this constant, alongside adding a
// real credential store and a real endpoint.
// =====================================================================

/** Hard-off activation switch. See the header: nothing in this
 *  build may set this to true. */
export const FBR_TRANSMISSION_ACTIVE = false;

/** The exact honest status shown in Settings and the tax report. */
export const FBR_NOT_ACTIVE_MESSAGE =
  "FBR integration is not active — credentials not configured";

/**
 * Whether FBR queue rows may be created for a sale. Creating rows
 * while inactive would mislead (a queue implies a drainer), so row
 * creation is gated on the same hard-off constant: in this build
 * this ALWAYS returns false and retail_fbr_queue stays empty.
 */
export function fbrQueueingActive(settings: { fbr_enabled: boolean }): boolean {
  return FBR_TRANSMISSION_ACTIVE && settings.fbr_enabled;
}

/** Invoice number from the tenant's prefix + per-tenant sequence:
 *  prefix "RT" + sequence 42 → "RT-000042". A bare sequence when no
 *  prefix is configured. */
export function buildFbrInvoiceNo(prefix: string | null | undefined, sequence: number): string {
  const seq = String(Math.max(Math.trunc(sequence), 0)).padStart(6, "0");
  const p = (prefix ?? "").trim();
  return p ? `${p}-${seq}` : seq;
}

export interface FbrInvoiceSale {
  id: string;
  created_at: string;
  counter_no: number | string;
  payment_method: string;
  subtotal_paisa: number | string;
  discount_paisa: number | string;
  tax_paisa: number | string;
  tax_rate_percent: number | string;
  tax_inclusive: boolean;
  tax_authority: string;
  total_paisa: number | string;
  items: {
    product_name: string;
    qty: number | string;
    unit_price_paisa: number | string;
    line_total_paisa: number | string;
    tax_paisa?: number | string;
  }[];
}

/**
 * The jsonb payload snapshot stored on a queue row: the invoice as
 * sold, figures exactly as stored on the sale — a future drainer
 * submits THIS, never a recomputation. Carries no credential and
 * claims no submission state.
 */
export function buildFbrQueuePayload(
  sale: FbrInvoiceSale,
  invoiceNo: string,
): Record<string, unknown> {
  const num = (v: number | string) => (typeof v === "string" ? Number(v) : v);
  return {
    invoice_no: invoiceNo,
    sale_id: sale.id,
    sold_at: sale.created_at,
    counter_no: num(sale.counter_no),
    payment_method: sale.payment_method,
    subtotal_paisa: num(sale.subtotal_paisa),
    discount_paisa: num(sale.discount_paisa),
    tax_paisa: num(sale.tax_paisa),
    tax_rate_percent: num(sale.tax_rate_percent),
    tax_inclusive: sale.tax_inclusive === true,
    tax_authority: sale.tax_authority,
    total_paisa: num(sale.total_paisa),
    items: sale.items.map((i) => ({
      product_name: i.product_name,
      qty: num(i.qty),
      unit_price_paisa: num(i.unit_price_paisa),
      line_total_paisa: num(i.line_total_paisa),
      tax_paisa: num(i.tax_paisa ?? 0),
    })),
  };
}
