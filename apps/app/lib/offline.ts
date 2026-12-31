// Offline sale sync — the server half of the outbox (lib/outbox.ts).
//
// A sale made while the till was offline is FINAL: the customer has
// already paid and left. So the policy here is deliberately different
// from the online path (lib/till.ts), which recomputes from live menu
// prices and rejects mismatches:
//
//   1. IDEMPOTENT — orders.client_ref is unique per tenant (006). A
//      re-sent op returns the existing order; a duplicate sale is
//      physically impossible.
//   2. SOLD TOTALS WIN — the order is recomputed from the op's price
//      SNAPSHOTS (exactly what the customer was charged) and must match
//      the op's stated sold totals to the paisa; that recomputation is
//      the integrity check, not a repricing.
//   3. VARIANCE IS RECORDED, NEVER BLOCKED — the same cart is ALSO
//      priced at sync-time database prices. The signed difference
//      lands in orders.price_variance_paisa (current - sold) where the
//      owner can see it (GET /api/till/offline-flags, Daily Sales meta).
//   4. APPROVALS ARE VERIFIED FOR THE RECORD — an approval discount's
//      PIN (captured at the till) is checked at sync; the outcome is
//      written to orders.discount_approved_by + the audit trail either
//      way. A failed check never un-sells the sale; it flags it.
//   5. NOTHING ELSE IS NEGOTIABLE — dead menu references (item deleted
//      while offline) are nulled out; the name/price snapshots carry
//      the history, exactly like online order_items.
import type { PoolClient } from "pg";
import {
  computeBill,
  karachiMoment,
  settlePayments,
  type BillInput,
  type CampaignInput,
  type CartLineInput,
  type DiscountSelection,
  type PaymentInput,
  type RoundingMode,
  type ServiceChargeInput,
} from "@asantech/billing";
import {
  loadEligibleAutoCampaigns,
  recordCampaignRedemptions,
} from "@/lib/campaigns";
import { featureEnabledInContext } from "@/lib/features";
import { audit, isUuid, type SessionClaims } from "@/lib/api";
import { decideOfflineSession } from "@/lib/offline-session";
import {
  resolveOfflineCustomer,
  type OfflineCustomerAction,
} from "@/lib/customers";
import { applyFbrForPaidOrder } from "@/lib/fbr";
import { earnLoyaltyForPaidOrder } from "@/lib/loyalty";
import { notifyOrderPaid } from "@/lib/notifications";
import { deductStockForPaidOrder } from "@/lib/inventory";
import { createTicketsForRound } from "@/lib/kot";
import { allocateTokenNo } from "@/lib/token";
import type {
  OfflineCampaignSnapshot,
  OfflineLineSnapshot,
  OfflinePayment,
  OfflineSaleOp,
  OfflineServiceCharge,
} from "@/lib/outbox";
import { verifySupervisorPassword } from "@/lib/approver";
import { parseOrderContext } from "@/lib/order-context";
import {
  campaignDiscountName,
  fail,
  fetchOrderDetail,
  insertOrderItems,
  isFailure,
  loadBillingConfig,
  serviceBreakdownJson,
  storedDiscountTotal,
  taxForProfile,
  type ApiFailure,
  type PreparedLineMeta,
  type PreparedOrder,
} from "@/lib/till";

const ROUNDING_MODES: RoundingMode[] = ["none", "nearest_rupee", "nearest_5", "nearest_10"];

// ---------------------------------------------------------------------------
// Op validation — the wire shape is untrusted JSON until proven otherwise.
// ---------------------------------------------------------------------------

function isIntIn(v: unknown, min: number, max: number): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
}

function parseLine(raw: unknown, index: number): OfflineLineSnapshot | ApiFailure {
  const at = `Line ${index + 1}`;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return fail(400, { error: `${at}: must be an object`, code: "BAD_OP", retryable: false });
  }
  const l = raw as Record<string, unknown>;
  const bad = (msg: string) => fail(400, { error: `${at}: ${msg}`, code: "BAD_OP", retryable: false });
  if (typeof l.name !== "string" || l.name.length === 0 || l.name.length > 160) return bad("name is required");
  if (!isIntIn(l.qty, 1, 999)) return bad("qty must be an integer between 1 and 999");
  if (!isIntIn(l.basePricePaisa, 0, 100_000_000)) return bad("basePricePaisa is invalid");
  if (!isIntIn(l.variantDeltaPaisa ?? 0, -100_000_000, 100_000_000)) return bad("variantDeltaPaisa is invalid");
  if (!isIntIn(l.lineDiscountPaisa ?? 0, 0, 100_000_000)) return bad("lineDiscountPaisa is invalid");
  for (const key of ["itemId", "dealId", "variantId", "categoryId"] as const) {
    if (l[key] !== undefined && l[key] !== null && !isUuid(l[key])) return bad(`${key} is invalid`);
  }
  const tax = l.taxRatePercent;
  if (!(typeof tax === "string" || typeof tax === "number") || !Number.isFinite(Number(tax))) {
    return bad("taxRatePercent is invalid");
  }
  if (l.taxInclusive !== undefined && typeof l.taxInclusive !== "boolean") {
    return bad("taxInclusive is invalid");
  }
  const addons: OfflineLineSnapshot["addons"] = [];
  const rawAddons = l.addons ?? [];
  if (!Array.isArray(rawAddons)) return bad("addons must be an array");
  for (const rawAddon of rawAddons) {
    if (!rawAddon || typeof rawAddon !== "object" || Array.isArray(rawAddon)) {
      return bad("addon entries must be objects");
    }
    const a = rawAddon as Record<string, unknown>;
    if (typeof a.name !== "string" || a.name.length === 0) return bad("addon name is required");
    if (!isIntIn(a.pricePaisa, 0, 100_000_000)) return bad("addon pricePaisa is invalid");
    if (!isIntIn(a.qty ?? 1, 1, 99)) return bad("addon qty is invalid");
    if (a.id !== undefined && a.id !== null && !isUuid(a.id)) return bad("addon id is invalid");
    addons.push({
      id: (a.id as string | null) ?? null,
      name: a.name,
      pricePaisa: a.pricePaisa as number,
      qty: (a.qty as number | undefined) ?? 1,
    });
  }
  return {
    itemId: (l.itemId as string | null) ?? null,
    dealId: (l.dealId as string | null) ?? null,
    categoryId: (l.categoryId as string | null) ?? null,
    variantId: (l.variantId as string | null) ?? null,
    name: l.name,
    variantName: typeof l.variantName === "string" ? l.variantName : null,
    basePricePaisa: l.basePricePaisa as number,
    variantDeltaPaisa: (l.variantDeltaPaisa as number | undefined) ?? 0,
    addons,
    qty: l.qty as number,
    taxRatePercent: tax as string | number,
    taxInclusive: l.taxInclusive === true,
    lineDiscountPaisa: (l.lineDiscountPaisa as number | undefined) ?? 0,
  };
}

export function parseOfflineOp(raw: unknown): OfflineSaleOp | ApiFailure {
  const bad = (msg: string, code = "BAD_OP") =>
    fail(400, { error: msg, code, retryable: false });
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return bad("Each op must be an object");
  }
  const o = raw as Record<string, unknown>;
  if (!isUuid(o.clientRef)) return bad("clientRef must be a UUID");
  if (!isUuid(o.branchId)) return bad("branchId is required");
  if (!isUuid(o.tillSessionId)) return bad("tillSessionId is required");
  if (
    o.type !== "dine_in" &&
    o.type !== "takeaway" &&
    o.type !== "service" &&
    o.type !== "drive_thru"
  ) {
    return bad("type is invalid");
  }
  // Schema 024: guests + per-type context ride the op. The sale is
  // never un-sold over display data — malformed context is dropped,
  // never a hard rejection (staff references are NOT re-verified at
  // sync; they were valid when rung).
  let guests: number | null = null;
  if (typeof o.guests === "number" && Number.isInteger(o.guests) && o.guests >= 1 && o.guests <= 200) {
    guests = o.guests;
  }
  let context: OfflineSaleOp["context"] = null;
  if (o.context && typeof o.context === "object" && !Array.isArray(o.context)) {
    const parsed = parseOrderContext({ context: o.context }, o.type);
    if (!isFailure(parsed)) context = parsed.context;
  }
  if (o.finalStatus !== "open" && o.finalStatus !== "held" && o.finalStatus !== "paid") {
    return bad("finalStatus is invalid");
  }
  const soldAt = typeof o.soldAt === "string" ? new Date(o.soldAt) : null;
  if (!soldAt || Number.isNaN(soldAt.getTime())) return bad("soldAt must be an ISO timestamp");
  if (soldAt.getTime() > Date.now() + 5 * 60_000) return bad("soldAt is in the future");
  if (o.tableId !== undefined && o.tableId !== null && !isUuid(o.tableId)) return bad("tableId is invalid");
  if (o.customerId !== undefined && o.customerId !== null && !isUuid(o.customerId)) {
    return bad("customerId is invalid");
  }
  // Mandatory-customer capture: a brand-new customer rung while offline
  // has no server id yet — the name (+phone) the cashier typed rides
  // the op and sync resolves it (match-or-create, lib/customers). Like
  // the context above, malformed capture data is DROPPED, never a hard
  // rejection: a completed sale is never un-sold over it.
  const customerName =
    typeof o.customerName === "string" && o.customerName.trim()
      ? o.customerName.trim().slice(0, 120)
      : null;
  const customerPhone =
    typeof o.customerPhone === "string" && o.customerPhone.trim()
      ? o.customerPhone.trim().slice(0, 40)
      : null;
  if (!Array.isArray(o.lines) || o.lines.length === 0 || o.lines.length > 100) {
    return bad("lines must be a non-empty array (max 100)");
  }
  const lines: OfflineLineSnapshot[] = [];
  for (let i = 0; i < o.lines.length; i++) {
    const line = parseLine(o.lines[i], i);
    if (isFailure(line)) return line;
    lines.push(line);
  }
  const totals = o.soldTotals as Record<string, unknown> | undefined;
  if (!totals || typeof totals !== "object") return bad("soldTotals is required");
  for (const k of ["subtotalPaisa", "discountTotalPaisa", "serviceTotalPaisa", "taxTotalPaisa", "grandTotalPaisa"]) {
    if (!isIntIn(totals[k], 0, 1_000_000_000)) return bad(`soldTotals.${k} is invalid`);
  }
  const charges: OfflineServiceCharge[] = [];
  const rawCharges = o.serviceCharges ?? [];
  if (!Array.isArray(rawCharges)) return bad("serviceCharges must be an array");
  for (const rc of rawCharges) {
    if (!rc || typeof rc !== "object" || Array.isArray(rc)) return bad("serviceCharges entries must be objects");
    const c = rc as Record<string, unknown>;
    if (typeof c.name !== "string" || (c.chargeType !== "percent" && c.chargeType !== "fixed")) {
      return bad("serviceCharges entry is invalid");
    }
    charges.push({
      name: c.name,
      chargeType: c.chargeType,
      valuePercent: (c.valuePercent as string | number | null) ?? null,
      valuePaisa: (c.valuePaisa as number | null) ?? null,
    });
  }
  let payments: OfflinePayment[] | null = null;
  if (o.finalStatus === "paid") {
    if (!Array.isArray(o.payments) || o.payments.length === 0) {
      return bad("A paid offline sale must carry its payments", "PAYMENTS_MISSING");
    }
    payments = [];
    for (const rp of o.payments) {
      if (!rp || typeof rp !== "object" || Array.isArray(rp)) return bad("payments entries must be objects");
      const p = rp as Record<string, unknown>;
      if (!isIntIn(p.amountPaisa, 1, 1_000_000_000) || !isIntIn(p.tenderedPaisa, 1, 1_000_000_000)) {
        return bad("payment amounts are invalid");
      }
      if (p.paymentMethodId !== undefined && p.paymentMethodId !== null && !isUuid(p.paymentMethodId)) {
        return bad("paymentMethodId is invalid");
      }
      payments.push({
        paymentMethodId: (p.paymentMethodId as string | null) ?? null,
        name: typeof p.name === "string" && p.name ? p.name : "Unknown method",
        type: typeof p.type === "string" && p.type ? p.type : "other",
        amountPaisa: p.amountPaisa,
        tenderedPaisa: p.tenderedPaisa,
      });
    }
  }
  const discount = (o.discount ?? null) as OfflineSaleOp["discount"];
  if (discount !== null) {
    if (typeof discount !== "object" || Array.isArray(discount)) return bad("discount is invalid");
    if (discount.kind !== "rule" && discount.kind !== "manual") return bad("discount.kind is invalid");
  }
  // Promotions (026): the op's campaign snapshots, validated like
  // everything else on the wire. Absent (older tills) = no campaigns.
  const campaigns: OfflineCampaignSnapshot[] = [];
  if (o.campaigns !== undefined && o.campaigns !== null) {
    if (!Array.isArray(o.campaigns) || o.campaigns.length > 50) {
      return bad("campaigns must be an array (max 50)");
    }
    for (const rc of o.campaigns) {
      if (!rc || typeof rc !== "object" || Array.isArray(rc)) return bad("campaigns entries must be objects");
      const c = rc as Record<string, unknown>;
      if (typeof c.name !== "string" || c.name.length === 0 || c.name.length > 160) {
        return bad("campaign name is invalid");
      }
      if (c.kind !== "percent" && c.kind !== "fixed") return bad("campaign kind is invalid");
      if (c.targetType !== "all" && c.targetType !== "categories" && c.targetType !== "items") {
        return bad("campaign targetType is invalid");
      }
      if (c.id !== undefined && c.id !== null && !isUuid(c.id)) return bad("campaign id is invalid");
      const targetIds: string[] = [];
      if (c.targetIds !== undefined && c.targetIds !== null) {
        if (!Array.isArray(c.targetIds) || c.targetIds.length > 500) return bad("campaign targetIds is invalid");
        for (const t of c.targetIds) {
          if (!isUuid(t)) return bad("campaign targetIds entries must be ids");
          targetIds.push(t);
        }
      }
      if (c.kind === "percent") {
        const v = Number(c.valuePercent);
        if (!Number.isFinite(v) || v <= 0 || v > 100) return bad("campaign valuePercent is invalid");
      } else if (!isIntIn(c.valuePaisa, 1, 100_000_000)) {
        return bad("campaign valuePaisa is invalid");
      }
      campaigns.push({
        id: (c.id as string | null) ?? null,
        name: c.name,
        kind: c.kind,
        valuePercent: (c.valuePercent as string | number | null) ?? null,
        valuePaisa: (c.valuePaisa as number | null) ?? null,
        targetType: c.targetType,
        targetIds,
      });
    }
  }
  const promotionsStacking =
    o.promotionsStacking === "combine" ? "combine" : "highest";
  // Schema 044: per-bill percent overrides ride the op like the
  // service-charge snapshot — validated to the same 0..100 range;
  // absent (older tills, non-Desi sales) = null, no override.
  const percentOverride = (raw: unknown, field: string) => {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > 100) {
      return bad(`${field} must be a percent between 0 and 100`);
    }
    return raw;
  };
  const servicePercentOverride = percentOverride(o.servicePercentOverride, "servicePercentOverride");
  if (isFailure(servicePercentOverride)) return servicePercentOverride;
  const taxPercentOverride = percentOverride(o.taxPercentOverride, "taxPercentOverride");
  if (isFailure(taxPercentOverride)) return taxPercentOverride;
  return {
    clientRef: o.clientRef,
    kind: "offline_sale",
    queuedAt: typeof o.queuedAt === "string" ? o.queuedAt : new Date().toISOString(),
    soldAt: soldAt.toISOString(),
    branchId: o.branchId,
    tillSessionId: o.tillSessionId,
    type: o.type,
    tableId: (o.tableId as string | null) ?? null,
    customerId: (o.customerId as string | null) ?? null,
    customerName,
    customerPhone,
    guests,
    context,
    finalStatus: o.finalStatus,
    lines,
    campaigns,
    promotionsStacking,
    discount,
    discountRuleId: isUuid(o.discountRuleId) ? o.discountRuleId : null,
    discountReasonId: isUuid(o.discountReasonId) ? o.discountReasonId : null,
    approvalPassword: typeof o.approvalPassword === "string" && o.approvalPassword ? o.approvalPassword : null,
    serviceCharges: charges,
    servicePercentOverride,
    taxPercentOverride,
    rounding: ROUNDING_MODES.includes(o.rounding as RoundingMode)
      ? (o.rounding as RoundingMode)
      : "none",
    soldTotals: {
      subtotalPaisa: totals.subtotalPaisa as number,
      discountTotalPaisa: totals.discountTotalPaisa as number,
      serviceTotalPaisa: totals.serviceTotalPaisa as number,
      taxTotalPaisa: totals.taxTotalPaisa as number,
      grandTotalPaisa: totals.grandTotalPaisa as number,
    },
    payments,
  };
}

// ---------------------------------------------------------------------------
// Bill reconstruction from snapshots — the integrity recomputation.
// ---------------------------------------------------------------------------

/** The op's snapshotted AUTO campaigns as engine inputs — fed back
 *  verbatim, never re-judged against the sync-time moment or the
 *  live schedule: the sale was rung under them (the deals policy). */
export function snapshotCampaignInputs(op: OfflineSaleOp): CampaignInput[] {
  return (op.campaigns ?? []).map((c) => ({
    // A snapshot with a dead/absent id still prices the bill; its
    // attribution id is scrubbed at write time (name carries it).
    id: c.id ?? "00000000-0000-0000-0000-000000000000",
    name: c.name,
    kind: c.kind,
    valuePercent: c.valuePercent ?? null,
    valuePaisa: c.valuePaisa ?? null,
    targetType: c.targetType,
    targetIds: c.targetIds,
  }));
}

function snapshotBillInput(op: OfflineSaleOp): BillInput {
  return {
    lines: op.lines.map((l): CartLineInput => ({
      name: l.name,
      qty: l.qty,
      basePricePaisa: l.basePricePaisa,
      variantDeltaPaisa: l.variantDeltaPaisa,
      addons: l.addons.map((a) => ({ name: a.name, pricePaisa: a.pricePaisa, qty: a.qty })),
      taxRatePercent: l.taxRatePercent,
      taxInclusive: l.taxInclusive === true,
      lineDiscountPaisa: l.lineDiscountPaisa,
      itemId: l.itemId,
      categoryId: l.categoryId ?? null,
      isDeal: l.dealId !== null,
    })),
    campaigns: snapshotCampaignInputs(op),
    promotionsStacking: op.promotionsStacking ?? "highest",
    discount: (op.discount as DiscountSelection | null) ?? null,
    // The money was taken with the discount applied; approval is a
    // record-keeping verification (step 4 of the header policy), not a
    // gate on arithmetic that already happened at the customer's table.
    discountApprovalGranted: true,
    serviceCharges: op.serviceCharges as ServiceChargeInput[],
    // Schema 044: the sale was rung at these rates — the snapshot
    // replay prices it at the same rates, never the sync-time
    // defaults, so the booked bill equals the sold bill.
    servicePercentOverride: op.servicePercentOverride ?? null,
    taxPercentOverride: op.taxPercentOverride ?? null,
    rounding: op.rounding,
    evaluatedAt: op.soldAt,
  };
}

/** Price the same cart at CURRENT database prices. Returns null when a
 *  line's menu row is gone (comparison impossible — caller records the
 *  skip in the audit trail and leaves the variance at 0). */
async function currentPriceGrandTotal(
  client: PoolClient,
  op: OfflineSaleOp,
): Promise<number | null> {
  const config = await loadBillingConfig(client, op.type);
  const lines: CartLineInput[] = [];
  for (const l of op.lines) {
    if (l.dealId) {
      const deal = await client.query<{ price_paisa: number }>(
        "SELECT price_paisa FROM deals WHERE id = $1",
        [l.dealId],
      );
      if (!deal.rows[0]) return null;
      lines.push({
        name: l.name,
        qty: l.qty,
        basePricePaisa: deal.rows[0].price_paisa,
        taxRatePercent: config.defaultTaxRate,
        taxInclusive: config.defaultTaxInclusive,
        lineDiscountPaisa: l.lineDiscountPaisa,
        isDeal: true,
      });
      continue;
    }
    if (l.itemId) {
      const item = await client.query<{
        price_paisa: number; tax_profile_id: string | null; category_id: string | null;
      }>(
        "SELECT price_paisa, tax_profile_id, category_id FROM menu_items WHERE id = $1",
        [l.itemId],
      );
      if (!item.rows[0]) return null;
      let base = item.rows[0].price_paisa;
      let delta = 0;
      if (l.variantId) {
        const v = await client.query<{ price_paisa: number | null; price_delta_paisa: number }>(
          "SELECT price_paisa, price_delta_paisa FROM item_variants WHERE id = $1 AND item_id = $2",
          [l.variantId, l.itemId],
        );
        if (!v.rows[0]) return null;
        if (v.rows[0].price_paisa !== null) base = v.rows[0].price_paisa;
        else delta = v.rows[0].price_delta_paisa;
      }
      const addons: CartLineInput["addons"] = [];
      for (const a of l.addons) {
        let price = a.pricePaisa;
        if (a.id) {
          const row = await client.query<{ price_paisa: number }>(
            "SELECT price_paisa FROM item_addons WHERE id = $1",
            [a.id],
          );
          if (row.rows[0]) price = row.rows[0].price_paisa;
        }
        addons.push({ name: a.name, pricePaisa: price, qty: a.qty });
      }
      const tax = taxForProfile(config, item.rows[0].tax_profile_id);
      lines.push({
        name: l.name,
        qty: l.qty,
        basePricePaisa: base,
        variantDeltaPaisa: delta,
        addons,
        taxRatePercent: tax.rate,
        taxInclusive: tax.inclusive,
        lineDiscountPaisa: l.lineDiscountPaisa,
        itemId: l.itemId,
        categoryId: item.rows[0].category_id,
      });
      continue;
    }
    // Free line: the snapshot IS the price, then and now.
    lines.push({
      name: l.name,
      qty: l.qty,
      basePricePaisa: l.basePricePaisa,
      taxRatePercent: config.defaultTaxRate,
      taxInclusive: config.defaultTaxInclusive,
      lineDiscountPaisa: l.lineDiscountPaisa,
    });
  }

  // Discount at current truth: the live rule row when it still exists,
  // else the snapshot's own parameters.
  let discount: DiscountSelection | null = (op.discount as DiscountSelection | null) ?? null;
  if (op.discountRuleId) {
    const rule = await client.query<{
      name: string; discount_type: "percent" | "fixed";
      value_percent: string | null; value_paisa: number | null;
      min_bill_paisa: number; cap_paisa: number | null;
      requires_approval: boolean; is_active: boolean;
      valid_from: Date | string | null; valid_to: Date | string | null;
    }>(
      `SELECT name, discount_type, value_percent, value_paisa, min_bill_paisa,
              cap_paisa, requires_approval, is_active, valid_from, valid_to
         FROM discount_rules WHERE id = $1`,
      [op.discountRuleId],
    );
    const r = rule.rows[0];
    if (r) {
      const iso = (v: Date | string | null) =>
        v === null ? null : v instanceof Date ? v.toISOString() : String(v);
      discount = {
        kind: "rule",
        rule: {
          id: op.discountRuleId,
          name: r.name,
          discountType: r.discount_type,
          valuePercent: r.value_percent,
          valuePaisa: r.value_paisa,
          minBillPaisa: r.min_bill_paisa,
          capPaisa: r.cap_paisa,
          requiresApproval: r.requires_approval,
          isActive: r.is_active,
          validFrom: iso(r.valid_from),
          validTo: iso(r.valid_to),
        },
      };
    }
  }
  // Campaigns at current truth: when the sale carried campaigns,
  // price the variance with the campaigns live NOW (eligible at the
  // sync moment, the tenant's current stacking) — a campaign created
  // or ended since the sale is exactly the kind of drift the
  // variance figure exists to show. With the feature off, none.
  const liveCampaigns =
    (op.campaigns ?? []).length > 0 &&
    (await featureEnabledInContext(client, "promotions"))
      ? await loadEligibleAutoCampaigns(client, karachiMoment(new Date()))
      : [];
  const bill = computeBill({
    lines,
    discount,
    campaigns: liveCampaigns,
    promotionsStacking: config.promotionsStacking,
    discountApprovalGranted: true,
    serviceCharges: config.serviceCharges,
    // Schema 044: the variance figure measures MENU PRICE drift —
    // the cashier's per-bill rate choice is not drift, so the
    // current-price comparison uses the same override rates.
    servicePercentOverride: op.servicePercentOverride ?? null,
    taxPercentOverride: op.taxPercentOverride ?? null,
    rounding: config.rounding,
    evaluatedAt: new Date().toISOString(),
  });
  if (bill.discount.status === "rejected") return null;
  return bill.grandTotalPaisa;
}

// ---------------------------------------------------------------------------
// Payments — shared by the fresh-create and the duplicate-pay paths.
// Mirrors POST /api/till/orders/[id]/pay, except the method row may be
// gone (the op's name/type snapshots are the fallback record).
// ---------------------------------------------------------------------------

async function applyOfflinePayments(
  client: PoolClient,
  session: SessionClaims,
  order: { id: string; grand_total_paisa: number },
  payments: OfflinePayment[],
  paidAt: string,
): Promise<{ changePaisa: number } | ApiFailure> {
  const parsed: {
    methodId: string | null; name: string; type: string; isCredit: boolean;
    isSystemTender: boolean;
    amountPaisa: number; tenderedPaisa: number;
  }[] = [];
  for (const p of payments) {
    let methodId: string | null = null;
    let name = p.name;
    let type = p.type;
    let isCredit = false;
    let isSystemTender = false;
    if (p.paymentMethodId) {
      const m = await client.query<{
        id: string; name: string; type: string; is_credit: boolean;
        is_staff_self: boolean; is_owner_khata: boolean;
      }>(
        "SELECT id, name, type, is_credit, is_staff_self, is_owner_khata FROM payment_methods WHERE id = $1",
        [p.paymentMethodId],
      );
      if (m.rows[0]) {
        methodId = m.rows[0].id;
        name = m.rows[0].name;
        type = m.rows[0].type;
        isCredit = m.rows[0].is_credit;
        // System tenders (052) are ONLINE-ONLY: the staff salary-
        // deduction tender settles only via the cashier's queue
        // confirm, and Owner Khata needs the live role + reserved-
        // customer checks the sync cannot perform (an op is queued
        // by one user and may sync under another's session).
        isSystemTender = m.rows[0].is_staff_self || m.rows[0].is_owner_khata;
      }
    }
    parsed.push({ methodId, name, type, isCredit, isSystemTender, amountPaisa: p.amountPaisa, tenderedPaisa: p.tenderedPaisa });
  }
  if (parsed.some((p) => p.isSystemTender)) {
    return fail(400, {
      error: "Offline sale used a system tender (Staff Self Order / Owner Credit) — those settle online only. Re-ring the bill online with a regular tender.",
      code: "SYSTEM_TENDER_OFFLINE",
      retryable: false,
    });
  }
  const enginePayments: PaymentInput[] = parsed.map((p) => ({
    methodType: p.type,
    amountPaisa: p.amountPaisa,
    tenderedPaisa: p.tenderedPaisa,
  }));
  const settle = settlePayments(order.grand_total_paisa, enginePayments);
  if (!settle.ok) {
    return fail(400, {
      error: `Offline payments do not settle the sold total: ${settle.message}`,
      code: "PAYMENTS_INCONSISTENT",
      retryable: false,
    });
  }
  for (const p of parsed) {
    await client.query(
      `INSERT INTO order_payments
         (tenant_id, order_id, payment_method_id, method_name_snapshot,
          method_type_snapshot, amount_paisa, tendered_paisa, change_paisa, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        session.tenantId, order.id, p.methodId, p.name, p.type,
        p.amountPaisa, p.tenderedPaisa, p.tenderedPaisa - p.amountPaisa,
        session.userId,
      ],
    );
  }
  // status and paid_at move together — the orders CHECK constraint
  // ((status = 'paid') = (paid_at IS NOT NULL)) demands it in one step.
  // paid_at is the SOLD time: the money changed hands at the table,
  // not when the sync happened to land.
  await client.query(
    "UPDATE orders SET status = 'paid', paid_at = $2, updated_at = now() WHERE id = $1",
    [order.id, paidAt],
  );
  // Phase 7 (M10): an offline sale deducts recipe stock exactly like an
  // online one — this function is the offline finalize chokepoint (the
  // fresh-create path and the duplicate-pay leg both end here), and
  // the hook itself is idempotent per order.
  await deductStockForPaidOrder(client, session, order.id);
  // Phase 9 (M13): the two fiscal side-effects of a payment land at
  // sync time for offline sales, exactly as they do at the till:
  //   * khata — a credit-method payment becomes a 'due' on the order's
  //     customer. An offline sale is NEVER un-sold (header policy), so
  //     a credit payment whose op carried no customer cannot book its
  //     due anywhere: the skip is written to the audit trail, loudly,
  //     instead of failing the sync.
  //   * FBR — the fiscal number is allocated + submitted now (the
  //     branch's sequence continues seamlessly across online/offline).
  const orderRow = await client.query<{
    customer_id: string | null; order_number: number;
  }>(
    "SELECT customer_id, order_number FROM orders WHERE id = $1",
    [order.id],
  );
  const creditPayments = parsed.filter((p) => p.isCredit);
  if (creditPayments.length > 0) {
    const customerId = orderRow.rows[0]?.customer_id ?? null;
    if (customerId) {
      for (const p of creditPayments) {
        await client.query(
          `INSERT INTO khata_entries
             (tenant_id, customer_id, kind, amount_paisa, note, order_id, created_by)
           VALUES ($1,$2,'due',$3,$4,$5,$6)`,
          [
            session.tenantId,
            customerId,
            p.amountPaisa,
            `Order #${orderRow.rows[0]?.order_number} — paid on credit (${p.name}, offline sale)`,
            order.id,
            session.userId,
          ],
        );
      }
    } else {
      await audit(client, session, "khata.skipped_no_customer", "order", order.id, {
        credit_paisa: creditPayments.reduce((a, p) => a + p.amountPaisa, 0),
        reason: "Offline sale paid with a credit method but the op carried no customer",
      });
    }
  }
  await applyFbrForPaidOrder(client, session, order.id);
  // Phase 10 (M15): loyalty points are earned at payment — for an
  // offline sale that moment is the sync, exactly like FBR above.
  await earnLoyaltyForPaidOrder(client, session, order.id);
  // Sound pass (Oct 2026): the owner's order_paid alert lands at
  // sync for an offline sale, exactly like FBR/loyalty above — the
  // producer can never throw, so it can never fail the sync.
  await notifyOrderPaid(client, session.tenantId, {
    orderId: order.id,
    orderNumber: orderRow.rows[0]?.order_number ?? 0,
    amountPaisa: order.grand_total_paisa,
    actorUserId: session.userId,
    offline: true,
  });
  return { changePaisa: settle.changePaisa };
}

// ---------------------------------------------------------------------------
// The sync itself — runs inside ONE withTenant transaction per op.
// ---------------------------------------------------------------------------

export interface SyncOutcome {
  detail: Awaited<ReturnType<typeof fetchOrderDetail>>;
  tickets: Awaited<ReturnType<typeof createTicketsForRound>>;
  priceVariancePaisa: number;
  alreadyExisted: boolean;
  paidNow: boolean;
}

export async function syncOfflineSale(
  client: PoolClient,
  session: SessionClaims,
  rawOp: unknown,
): Promise<SyncOutcome | ApiFailure> {
  const parsed = parseOfflineOp(rawOp);
  if (isFailure(parsed)) return parsed;
  const op = parsed;

  const branch = await client.query(
    "SELECT id FROM branches WHERE id = $1 AND is_active = true",
    [op.branchId],
  );
  if (branch.rowCount === 0) {
    return fail(400, { error: "Branch not found", code: "BRANCH_NOT_FOUND", retryable: false });
  }
  const till = await client.query("SELECT * FROM till_sessions WHERE id = $1", [op.tillSessionId]);
  const tillRow = till.rows[0];
  if (!tillRow) {
    return fail(400, { error: "Till session not found", code: "SESSION_NOT_FOUND", retryable: false });
  }
  if (tillRow.branch_id !== op.branchId) {
    return fail(400, { error: "Till session belongs to a different branch", code: "BAD_OP", retryable: false });
  }
  if (tillRow.opened_by !== session.userId) {
    return fail(403, { error: "This till session belongs to another cashier", code: "NOT_YOUR_SESSION", retryable: false });
  }

  // --- Session placement (Oct 23, 2026): a queued sale belongs to
  // the cashier and the branch, not to the drawer session it was
  // rung under. If that session has since closed, the sale re-homes
  // to the same cashier's currently-open session on this branch
  // (lib/offline-session) instead of stranding in the outbox
  // forever — the Rs 7,079 lesson. The move is resolved ONCE, here,
  // and both paths below (a fresh sale, and the pay leg of a sale
  // that already landed) honour it. Only when the cashier has no
  // open session on the branch does the closed-session refusal
  // stand. The audit row is written at the point the re-homed sale
  // actually lands (below), inside the same transaction.
  let rehomeTo: string | null = null;
  if (tillRow.status !== "open") {
    const open = await client.query<{ id: string }>(
      `SELECT id FROM till_sessions
        WHERE branch_id = $1 AND opened_by = $2 AND status = 'open'
        ORDER BY opened_at DESC LIMIT 1`,
      [op.branchId, session.userId],
    );
    const decision = decideOfflineSession({
      opSessionOpenedBy: tillRow.opened_by,
      opSessionStatus: tillRow.status,
      openSessionForUser: open.rows[0] ?? null,
    });
    if (decision.kind === "rehome") rehomeTo = decision.toSessionId;
  }

  // --- Idempotency: this client_ref already landed? -----------------------
  const existing = await client.query(
    "SELECT * FROM orders WHERE client_ref = $1",
    [op.clientRef],
  );
  if (existing.rows[0]) {
    const order = existing.rows[0];
    let paidNow = false;
    if (
      op.finalStatus === "paid" &&
      (order.status === "open" || order.status === "held")
    ) {
      // The create committed earlier but the pay leg never landed (or
      // the response was lost mid-drain): finish the sale now.
      if (tillRow.status !== "open" && !rehomeTo) {
        return fail(409, {
          error: "The till session is closed — this queued payment cannot be applied",
          code: "SESSION_CLOSED",
          retryable: false,
        });
      }
      if (rehomeTo) {
        // The payment's money belongs in the drawer that is open
        // now: move the order onto the cashier's live session so
        // its expected cash reconciles there, and audit the move.
        await client.query(
          "UPDATE orders SET till_session_id = $1 WHERE id = $2",
          [rehomeTo, order.id],
        );
        await audit(client, session, "order.offline_rehomed", "order", order.id, {
          client_ref: op.clientRef,
          from_session: op.tillSessionId,
          to_session: rehomeTo,
          leg: "pay",
        });
      }
      const paid = await applyOfflinePayments(
        client, session,
        { id: order.id, grand_total_paisa: order.grand_total_paisa },
        op.payments ?? [],
        op.soldAt,
      );
      if (isFailure(paid)) return paid;
      paidNow = true;
    }
    const detail = await fetchOrderDetail(client, order.id);
    return {
      detail,
      tickets: [],
      priceVariancePaisa: order.price_variance_paisa ?? 0,
      alreadyExisted: true,
      paidNow,
    };
  }

  // A fresh op needs a live drawer: orders may not be attached to a
  // closed session (its Z-report is already final). The till enforces
  // the same rule before close — this is the server-side backstop.
  // Session placement (above) is the one exception: with a re-home
  // target the sale attaches to the cashier's OPEN session instead,
  // so a sale rung under a since-closed drawer still lands exactly
  // once, in the drawer whose expected cash the money joins.
  if (tillRow.status !== "open") {
    if (!rehomeTo) {
      return fail(409, {
        error: "The till session is closed — queued sales for it cannot sync",
        code: "SESSION_CLOSED",
        retryable: false,
      });
    }
    op.tillSessionId = rehomeTo;
    await audit(client, session, "order.offline_rehomed", "order", null, {
      client_ref: op.clientRef,
      from_session: tillRow.id,
      to_session: rehomeTo,
      leg: "create",
    });
  }

  // --- Integrity: recompute from the snapshots, compare to the sale. -----
  const bill = computeBill(snapshotBillInput(op));
  if (bill.discount.status === "rejected") {
    return fail(422, {
      error: `Sold discount cannot be reproduced: ${bill.discount.message}`,
      code: "TOTALS_INCONSISTENT",
      retryable: false,
    });
  }
  const t = op.soldTotals;
  if (
    bill.subtotalPaisa !== t.subtotalPaisa ||
    storedDiscountTotal(bill) !== t.discountTotalPaisa ||
    bill.serviceTotalPaisa !== t.serviceTotalPaisa ||
    bill.taxTotalPaisa !== t.taxTotalPaisa ||
    bill.grandTotalPaisa !== t.grandTotalPaisa
  ) {
    return fail(422, {
      error:
        `Sold totals do not match the snapshot recomputation ` +
        `(sold grand ${t.grandTotalPaisa}, recomputed ${bill.grandTotalPaisa})`,
      code: "TOTALS_INCONSISTENT",
      retryable: false,
    });
  }

  // --- Approval verification, for the record. ------------------------------
  let discountApprovedBy: string | null = null;
  let approvalFailed = false;
  let discountName: string | null = null;
  let discountRuleId: string | null = null;
  if (op.discount?.kind === "rule") {
    discountName = op.discount.rule.name;
    const ruleRes = op.discountRuleId
      ? await client.query<{ id: string; name: string; requires_approval: boolean; reason_id: string | null }>(
          "SELECT id, name, requires_approval, reason_id FROM discount_rules WHERE id = $1",
          [op.discountRuleId],
        )
      : null;
    const ruleRow = ruleRes?.rows[0];
    if (ruleRow) {
      discountRuleId = ruleRow.id;
      discountName = ruleRow.name;
    }
    const requires = ruleRow ? ruleRow.requires_approval : Boolean(op.discount.rule.requiresApproval);
    if (requires) {
      if (op.approvalPassword) {
        const approver = await verifySupervisorPassword(client, op.approvalPassword);
        if (approver) discountApprovedBy = approver.userId;
        else approvalFailed = true;
      } else {
        approvalFailed = true;
      }
    }
  } else if (op.discount?.kind === "manual") {
    discountName = op.discount.name ?? "Manual discount";
  }
  let discountReasonId: string | null = null;
  if (op.discountReasonId) {
    const reason = await client.query(
      "SELECT id FROM discount_reasons WHERE id = $1 AND is_active = true",
      [op.discountReasonId],
    );
    if (reason.rowCount) discountReasonId = op.discountReasonId;
  }

  // --- Promotions (026): name the campaign discount, scrub dead refs.
  // The snapshot recompute above already applied the campaigns the
  // sale was rung under (that is what makes the totals check honest);
  // here we only decide the order's discount bookkeeping, exactly as
  // the online path does after its compute.
  const campaignApplications = bill.campaigns.applications;
  let discountSource: PreparedOrder["discountSource"] = discountRuleId
    ? "rule"
    : discountName
      ? "manual"
      : null;
  if (bill.campaigns.supersededDiscount) {
    // Stacking dropped the sold bill-level discount whole: the
    // campaigns are the discount of record, the rule ref goes too.
    discountRuleId = null;
    discountSource = "campaign";
    discountName = campaignDiscountName(campaignApplications);
  } else if (discountSource === null && campaignApplications.length > 0) {
    discountSource = "campaign";
    discountName = campaignDiscountName(campaignApplications);
  }
  const campaignIds = [
    ...new Set((op.campaigns ?? []).map((c) => c.id).filter(Boolean)),
  ] as string[];
  const liveCampaignIds = new Set(
    campaignIds.length
      ? (
          await client.query<{ id: string }>(
            "SELECT id FROM campaigns WHERE id = ANY($1)",
            [campaignIds],
          )
        ).rows.map((r) => r.id)
      : [],
  );

  // --- Scrub references that may have died while the till was offline. ----
  const itemIds = [...new Set(op.lines.map((l) => l.itemId).filter(Boolean))] as string[];
  const dealIds = [...new Set(op.lines.map((l) => l.dealId).filter(Boolean))] as string[];
  const variantIds = [...new Set(op.lines.map((l) => l.variantId).filter(Boolean))] as string[];
  const liveItems = new Set(
    itemIds.length
      ? (await client.query<{ id: string }>("SELECT id FROM menu_items WHERE id = ANY($1)", [itemIds])).rows.map((r) => r.id)
      : [],
  );
  const liveDeals = new Set(
    dealIds.length
      ? (await client.query<{ id: string }>("SELECT id FROM deals WHERE id = ANY($1)", [dealIds])).rows.map((r) => r.id)
      : [],
  );
  const liveVariantRows = variantIds.length
    ? (
        await client.query<{ id: string; name: string }>(
          "SELECT id, name FROM item_variants WHERE id = ANY($1)",
          [variantIds],
        )
      ).rows
    : [];
  const liveVariants = new Set(liveVariantRows.map((r) => r.id));
  // Variant guarantee (Oct 23, 2026): the variant NAME stamped on
  // the order line is resolved HERE, from item_variants — exactly
  // like the online path (lib/till's line builder) and like this
  // scrub's own price re-read above. The op's client-sent name is
  // only a fallback for a row that vanished mid-sync; an op queued
  // without the name (an older till) must still land its "(Full)"
  // on the kitchen slip.
  const liveVariantNames = new Map(liveVariantRows.map((r) => [r.id, r.name]));
  let customerId: string | null = null;
  if (op.customerId) {
    const c = await client.query(
      "SELECT id FROM customers WHERE id = $1 AND is_active = true AND merged_into_id IS NULL",
      [op.customerId],
    );
    if (c.rowCount) customerId = op.customerId;
  }
  // Mandatory-customer: no known customer id rode the op, but the
  // cashier captured a brand-new customer's name (+phone) at the till —
  // resolve it now (phone match → create → unambiguous exact-name
  // match). An unresolvable capture never blocks the sale; it is
  // audited below and the order stays unlinked for back-office fixing.
  let offlineCustomerAction: OfflineCustomerAction | null = null;
  if (!customerId && (op.customerName || op.customerPhone)) {
    const resolved = await resolveOfflineCustomer(client, session.tenantId, {
      name: op.customerName ?? "",
      phone: op.customerPhone ?? null,
    });
    customerId = resolved.customerId;
    offlineCustomerAction = resolved.action;
  }
  let tableId: string | null = null;
  if (op.tableId) {
    const tb = await client.query(
      "SELECT id FROM dining_tables WHERE id = $1 AND branch_id = $2 AND is_active = true",
      [op.tableId, op.branchId],
    );
    if (tb.rowCount) tableId = op.tableId;
  }

  // Deal components ride along as snapshots, exactly like the online path.
  const lineMeta: PreparedLineMeta[] = [];
  for (const l of op.lines) {
    let addons: PreparedLineMeta["addons"] = l.addons.map((a) => ({
      id: a.id,
      name: a.name,
      price_paisa: a.pricePaisa,
      qty: a.qty,
    }));
    if (l.dealId && liveDeals.has(l.dealId)) {
      const comps = await client.query<{
        item_id: string; item_name: string; qty: number; item_price: number;
      }>(
        `SELECT di.item_id, mi.name AS item_name, di.qty, mi.price_paisa AS item_price
           FROM deal_items di JOIN menu_items mi ON mi.id = di.item_id
          WHERE di.deal_id = $1 ORDER BY di.sort_order, mi.name`,
        [l.dealId],
      );
      addons = comps.rows.map((c) => ({
        id: c.item_id,
        name: c.item_name,
        price_paisa: 0,
        qty: c.qty,
        deal_component: true,
        // Standalone price snapshot for deal-savings reporting, as
        // in the online path (the sync-time price — the closest
        // truth available for a sale rung offline earlier).
        menu_price_paisa: c.item_price,
      }));
    }
    lineMeta.push({
      item_id: l.itemId && liveItems.has(l.itemId) ? l.itemId : null,
      deal_id: l.dealId && liveDeals.has(l.dealId) ? l.dealId : null,
      variant_id: l.variantId && liveVariants.has(l.variantId) ? l.variantId : null,
      variant_name:
        l.variantId && liveVariants.has(l.variantId)
          ? (liveVariantNames.get(l.variantId) ?? l.variantName)
          : null,
      addons,
      kot_round: 1,
    });
  }

  // --- Variance: what would this cart cost at today's prices? -------------
  const currentGrand = await currentPriceGrandTotal(client, op);
  const varianceSkipped = currentGrand === null;
  const priceVariancePaisa = varianceSkipped ? 0 : currentGrand - bill.grandTotalPaisa;

  // --- Persist: the order is booked at its SOLD time / trading day. -------
  const td = await client.query<{ trading_day: string }>(
    `SELECT (($1::timestamptz AT TIME ZONE 'Asia/Karachi')::date)::text AS trading_day`,
    [op.soldAt],
  );
  const tradingDay = td.rows[0].trading_day;
  const counter = await client.query<{ last_number: number }>(
    `INSERT INTO order_counters (tenant_id, branch_id, trading_day, last_number)
     VALUES ($1, $2, $3, 1)
     ON CONFLICT (tenant_id, branch_id, trading_day)
     DO UPDATE SET last_number = order_counters.last_number + 1
     RETURNING last_number`,
    [session.tenantId, op.branchId, tradingDay],
  );
  const orderNumber = counter.rows[0].last_number;
  // Invoice Studio (027): an offline sale gets its token when it is
  // BOOKED (here, at sync) for its sold trading day — the same moment
  // and the same day its order number is allocated.
  const tokenNo = await allocateTokenNo(
    client,
    session.tenantId,
    op.branchId,
    tradingDay,
  );
  const isPaid = op.finalStatus === "paid";

  const inserted = await client.query(
    `INSERT INTO orders
       (tenant_id, branch_id, till_session_id, order_number, token_no, trading_day,
        type, table_id, status, subtotal_paisa, discount_total_paisa,
        service_total_paisa, tax_total_paisa, grand_total_paisa,
        service_breakdown, tax_breakdown, discount_rule_id,
        discount_reason_id, discount_name, discount_approved_by, created_by,
        customer_id, client_ref, synced_from_offline, price_variance_paisa,
        created_at, paid_at, discount_source, guests, order_context,
        service_percent_override, tax_percent_override)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,true,$24,$25,$26,$27,$28,$29,$30,$31)
     RETURNING id`,
    [
      session.tenantId,
      op.branchId,
      op.tillSessionId,
      orderNumber,
      tokenNo,
      tradingDay,
      op.type,
      tableId,
      isPaid ? "open" : op.finalStatus, // pay leg below flips paid ones
      bill.subtotalPaisa,
      storedDiscountTotal(bill),
      bill.serviceTotalPaisa,
      bill.taxTotalPaisa,
      bill.grandTotalPaisa,
      serviceBreakdownJson(bill, op.servicePercentOverride ?? null),
      JSON.stringify(bill.taxGroups.map((g) => ({ rate_percent: g.ratePercent, taxable_paisa: g.taxablePaisa, tax_paisa: g.taxPaisa, included_paisa: g.includedPaisa }))),
      discountRuleId,
      discountReasonId,
      discountName,
      discountApprovedBy,
      session.userId,
      customerId,
      op.clientRef,
      priceVariancePaisa,
      op.soldAt,
      null,
      discountSource,
      op.guests ?? null,
      op.context ? JSON.stringify(op.context) : null,
      op.servicePercentOverride ?? null,
      op.taxPercentOverride ?? null,
    ],
  );
  const orderId = inserted.rows[0].id as string;

  const prepared: PreparedOrder = {
    bill,
    lineMeta,
    discountRuleId,
    discountReasonId,
    discountName,
    discountApprovedBy,
    // Offline ops (Phase 5) carry rule/manual discounts only — the
    // op schema has no coupon/loyalty fields, so an offline order's
    // discount_source is derived from what it does carry: a rule, a
    // manual discount, or (026) the campaigns it was rung under.
    discountSource,
    couponId: null,
    loyaltyPoints: 0,
    campaignApplications,
    servicePercentOverride: op.servicePercentOverride ?? null,
    taxPercentOverride: op.taxPercentOverride ?? null,
  };
  await insertOrderItems(client, session.tenantId, orderId, prepared);
  if (campaignApplications.length > 0) {
    // Promotions (026): attribution for the synced sale — campaign
    // refs that died while offline are nulled, the name snapshot
    // carries the history (the dead-reference policy, point 5).
    await recordCampaignRedemptions(client, {
      tenantId: session.tenantId,
      orderId,
      customerId,
      applications: campaignApplications,
      liveIds: liveCampaignIds,
    });
  }
  const tickets = await createTicketsForRound(
    client,
    session.tenantId,
    { id: orderId, branch_id: op.branchId },
    1,
  );

  if (isPaid) {
    const paid = await applyOfflinePayments(
      client, session,
      { id: orderId, grand_total_paisa: bill.grandTotalPaisa },
      op.payments ?? [],
      op.soldAt,
    );
    if (isFailure(paid)) return paid;
  }

  if (offlineCustomerAction === "create" && customerId) {
    await audit(client, session, "customer.created_from_offline", "customer", customerId, {
      order_id: orderId,
      name: op.customerName,
      phone: op.customerPhone,
    });
  }
  if (offlineCustomerAction === "unmatched") {
    await audit(client, session, "offline_customer.unmatched", "order", orderId, {
      captured_name: op.customerName,
      captured_phone: op.customerPhone,
    });
  }
  await audit(client, session, "order.sync", "order", orderId, {
    client_ref: op.clientRef,
    order_number: orderNumber,
    offline: true,
    sold_at: op.soldAt,
    grand_total_paisa: bill.grandTotalPaisa,
    price_variance_paisa: priceVariancePaisa,
    variance_skipped: varianceSkipped,
    approval_failed: approvalFailed,
    tickets: tickets.length,
    customer_action: offlineCustomerAction,
  });
  const detail = await fetchOrderDetail(client, orderId);
  return { detail, tickets, priceVariancePaisa, alreadyExisted: false, paidNow: isPaid };
}
