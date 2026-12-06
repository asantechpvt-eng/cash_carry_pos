// Customer-only updates on a kitchen-sealed order (pure).
//
// The cart PUT (PUT /api/till/orders/[id]) seals an order once the
// kitchen has acknowledged any of its tickets: the kitchen is
// cooking THIS cart, so rewriting it underneath them is refused
// (400 KITCHEN_IN_PROGRESS — void and re-ring instead). That seal
// also used to catch the CUSTOMER in its net, because the customer
// is one column of the same UPDATE — yet the customer is not
// something the kitchen cooks. The trap is real at a KDS till: a
// waiter sends an order, the kitchen acknowledges within seconds,
// and from then on the cashier cannot attach a customer without
// paying in the same breath (attach-without-paying), cannot
// correct a wrong customer (the pay route refuses a swap by
// design), and cannot arm the Owner Khata (its attach PUTs at
// once) — every one of those PUTs died on the kitchen seal.
//
// This module is the server-verified test the PUT now applies when
// the seal trips: the submitted cart is re-priced by the ordinary
// engine (prepareOrder) and compared against the stored order. If
// EVERY content- and money-bearing fact is identical — the lines
// (items, deals, variants, quantities, unit prices, line
// discounts, line totals, taxes, addons), the order totals, the
// discount's identity (rule / reason / source), the percent
// overrides, the campaign attribution, and the non-cart fields
// (table, guests, context, delivery address/zone) — then the only
// thing the write can change is the customer, and the route
// applies ONLY that column (plus its audit row). Anything else
// differing keeps the seal's refusal, byte for byte.
//
// Deliberately NOT compared, because the customer-only write never
// rewrites them (the stored values stand whatever the body says):
//   - discount_name / discount_approved_by — attribution metadata
//     of a discount whose rule, reason and amount ARE compared. A
//     renamed rule, or a different supervisor re-approving the
//     identical discount, must not block a customer attach.
//   - line name snapshots for item/deal lines — the id carries the
//     identity; a menu rename is not a different dish. A FREE
//     line's name IS its identity (no id exists), so free-line
//     names are compared.
//   - kot_round per line — the till never re-states rounds on a
//     PUT (its body carries none), and this path never touches
//     tickets, so the stored rounds stand regardless.
//   - line ORDER — the Desi panel legitimately saves newest-first;
//     both sides are compared as a multiset.

import type { PreparedOrder } from "@/lib/till";

/** One cart line reduced to everything the kitchen cooks and the
 *  customer pays for — the unit of the identity comparison. */
export interface AttachLineShape {
  itemId: string | null;
  dealId: string | null;
  variantId: string | null;
  qty: number;
  unitPricePaisa: number;
  lineDiscountPaisa: number;
  lineTotalPaisa: number;
  taxRatePercent: number;
  taxPaisa: number;
  /** Compared ONLY for free lines (no item/deal id): there the
   *  name is the line's whole identity. Null elsewhere. */
  freeLineName: string | null;
  addons: {
    id: string | null;
    qty: number;
    pricePaisa: number;
    dealComponent: boolean;
  }[];
}

function addonSignature(
  addons: AttachLineShape["addons"],
): string {
  return addons
    .map(
      (a) =>
        `${a.id ?? ""}x${a.qty}@${a.pricePaisa}${a.dealComponent ? "#deal" : ""}`,
    )
    .sort()
    .join(",");
}

/** The canonical multiset signature of a cart's lines: two carts
 *  with the same signature carry exactly what the kitchen was
 *  given — same dishes, variants, quantities, addons and prices. */
export function attachLineSignature(lines: AttachLineShape[]): string {
  return lines
    .map((l) =>
      [
        l.itemId ?? "",
        l.dealId ?? "",
        l.variantId ?? "",
        l.qty,
        l.unitPricePaisa,
        l.lineDiscountPaisa,
        l.lineTotalPaisa,
        l.taxRatePercent,
        l.taxPaisa,
        l.freeLineName ?? "",
        addonSignature(l.addons),
      ].join("|"),
    )
    .sort()
    .join("||");
}

/** JSON with recursively sorted object keys, so two context
 *  objects compare by content, never by key order. */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export interface AttachTotals {
  subtotalPaisa: number;
  discountTotalPaisa: number;
  serviceTotalPaisa: number;
  taxTotalPaisa: number;
  grandTotalPaisa: number;
  deliveryFeePaisa: number;
}

export interface AttachDiscountIdentity {
  ruleId: string | null;
  reasonId: string | null;
  source: string | null;
}

export interface AttachOverrides {
  servicePercent: number | null;
  taxPercent: number | null;
}

export interface AttachFields {
  tableId: string | null;
  guests: number | null;
  /** canonicalJson of the order context (or "null"). */
  contextJson: string;
  deliveryAddress: string | null;
  deliveryZoneId: string | null;
}

export interface AttachCampaign {
  campaignId: string | null;
  amountPaisa: number;
}

export interface CustomerOnlyFacts {
  submittedLines: AttachLineShape[];
  storedLines: AttachLineShape[];
  submittedTotals: AttachTotals;
  storedTotals: AttachTotals;
  submittedDiscount: AttachDiscountIdentity;
  storedDiscount: AttachDiscountIdentity;
  submittedOverrides: AttachOverrides;
  storedOverrides: AttachOverrides;
  submittedFields: AttachFields;
  storedFields: AttachFields;
  submittedCampaigns: AttachCampaign[];
  storedCampaigns: AttachCampaign[];
}

export type CustomerOnlyVerdict =
  | { ok: true }
  | { ok: false; reason: string };

// ---------------------------------------------------------------------------
// Adapters: the engine's freshly priced bill (the submitted cart)
// and the stored order_items rows, reduced to AttachLineShape.
// ---------------------------------------------------------------------------

/** The submitted cart, as the engine just priced it: bill lines
 *  zipped with their resolution metadata (the same pairing
 *  insertOrderItems persists). */
export function preparedLineShapes(prepared: PreparedOrder): AttachLineShape[] {
  return prepared.bill.lines.map((line, i) => {
    const meta = prepared.lineMeta[i];
    const itemId = meta?.item_id ?? null;
    const dealId = meta?.deal_id ?? null;
    return {
      itemId,
      dealId,
      variantId: meta?.variant_id ?? null,
      qty: line.qty,
      unitPricePaisa: line.unitPricePaisa,
      lineDiscountPaisa: line.lineDiscountPaisa,
      lineTotalPaisa: line.netPaisa,
      taxRatePercent: Number(line.taxRatePercent),
      taxPaisa: line.taxPaisa,
      freeLineName: itemId === null && dealId === null ? line.name : null,
      addons: (meta?.addons ?? []).map((a) => ({
        id: a.id ?? null,
        qty: a.qty,
        pricePaisa: a.price_paisa,
        dealComponent: a.deal_component === true,
      })),
    };
  });
}

/** The stored order_items row shape the adapter reads (SELECT *
 *  rows: numeric columns arrive as strings from pg). */
export interface StoredItemRowShape {
  item_id: string | null;
  deal_id: string | null;
  variant_id: string | null;
  name_snapshot: string;
  qty: number;
  unit_price_paisa: number;
  line_discount_paisa: number;
  line_total_paisa: number;
  tax_rate_percent: string | number;
  tax_paisa: number;
  addons: unknown;
}

interface StoredAddonShape {
  id?: string | null;
  qty?: number;
  price_paisa?: number;
  deal_component?: boolean;
}

/** The stored cart: the order's live (non-voided) item rows. */
export function storedLineShapes(rows: StoredItemRowShape[]): AttachLineShape[] {
  return rows.map((r) => {
    const addons = Array.isArray(r.addons)
      ? (r.addons as StoredAddonShape[])
      : [];
    return {
      itemId: r.item_id,
      dealId: r.deal_id,
      variantId: r.variant_id,
      qty: r.qty,
      unitPricePaisa: r.unit_price_paisa,
      lineDiscountPaisa: r.line_discount_paisa,
      lineTotalPaisa: r.line_total_paisa,
      taxRatePercent: Number(r.tax_rate_percent),
      taxPaisa: r.tax_paisa,
      freeLineName:
        r.item_id === null && r.deal_id === null ? r.name_snapshot : null,
      addons: addons.map((a) => ({
        id: a.id ?? null,
        qty: a.qty ?? 0,
        pricePaisa: a.price_paisa ?? 0,
        dealComponent: a.deal_component === true,
      })),
    };
  });
}

function campaignSignature(campaigns: AttachCampaign[]): string {
  return campaigns
    .filter((c) => c.amountPaisa > 0)
    .map((c) => `${c.campaignId ?? ""}:${c.amountPaisa}`)
    .sort()
    .join(",");
}

function overridesEqual(a: AttachOverrides, b: AttachOverrides): boolean {
  const eq = (x: number | null, y: number | null) =>
    x === null && y === null ? true : x !== null && y !== null && x === y;
  return eq(a.servicePercent, b.servicePercent) && eq(a.taxPercent, b.taxPercent);
}

/** The whole test: is the submitted cart the stored cart in every
 *  respect but (possibly) the customer? The route calls this ONLY
 *  when the kitchen seal has tripped; a refusal here keeps the
 *  seal's own refusal, so a wrong "identical" is the only failure
 *  mode that matters — every check below errs towards refusing. */
export function customerOnlyDiff(facts: CustomerOnlyFacts): CustomerOnlyVerdict {
  if (
    attachLineSignature(facts.submittedLines) !==
    attachLineSignature(facts.storedLines)
  ) {
    return { ok: false, reason: "lines differ" };
  }
  const t = facts.submittedTotals;
  const s = facts.storedTotals;
  if (
    t.subtotalPaisa !== s.subtotalPaisa ||
    t.discountTotalPaisa !== s.discountTotalPaisa ||
    t.serviceTotalPaisa !== s.serviceTotalPaisa ||
    t.taxTotalPaisa !== s.taxTotalPaisa ||
    t.grandTotalPaisa !== s.grandTotalPaisa ||
    t.deliveryFeePaisa !== s.deliveryFeePaisa
  ) {
    return { ok: false, reason: "totals differ" };
  }
  if (
    facts.submittedDiscount.ruleId !== facts.storedDiscount.ruleId ||
    facts.submittedDiscount.reasonId !== facts.storedDiscount.reasonId ||
    facts.submittedDiscount.source !== facts.storedDiscount.source
  ) {
    return { ok: false, reason: "discount differs" };
  }
  if (!overridesEqual(facts.submittedOverrides, facts.storedOverrides)) {
    return { ok: false, reason: "percent overrides differ" };
  }
  if (
    campaignSignature(facts.submittedCampaigns) !==
    campaignSignature(facts.storedCampaigns)
  ) {
    return { ok: false, reason: "campaigns differ" };
  }
  const f = facts.submittedFields;
  const g = facts.storedFields;
  if (
    f.tableId !== g.tableId ||
    f.guests !== g.guests ||
    f.contextJson !== g.contextJson ||
    f.deliveryAddress !== g.deliveryAddress ||
    f.deliveryZoneId !== g.deliveryZoneId
  ) {
    return { ok: false, reason: "order fields differ" };
  }
  return { ok: true };
}
