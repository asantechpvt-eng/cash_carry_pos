// Local documents for offline-queued sales (owner order, Oct 23
// 2026: "agr net ni h to pura software hr chez chlni chahye" — with
// no connection the till's OWN paper must still work). A sale queued
// in the outbox (lib/outbox.ts) has no server order yet: no order
// number, no tickets, no stored receipt. Everything the printed
// documents need is nevertheless already on the device — the op
// carries the sold lines with their price/variant snapshots, the
// sold totals, and the payments — and the totals can be re-derived
// EXACTLY, because the op's snapshots feed the same billing engine
// the server replays at sync (lib/offline.ts snapshotBillInput).
//
// This module assembles the two local documents from an op:
//
//   * a kitchen-slip document in the KotSlipDoc shape the till's
//     slip overlay and the QZ serializer already render — one ticket
//     for the whole order (the server splits per station at sync;
//     this device never knew the station split, and the kitchen
//     cooks from the same lines either way), items grouped by
//     kitchen section when the snapshots carry one, exactly like
//     the server ticket of a Desi tenant;
//   * a receipt payload in the ReceiptData shape ReceiptView and
//     PreBillSlip already render — figures recomputed with
//     computeBill over the op's own snapshot mapping (a mirror of
//     the server's), so the local bill/receipt ties to the paisa
//     with what sync will store.
//
// HONESTY RULES (the reason the label exists): a queued sale has NO
// order number and NO FBR invoice — those are the server's to give,
// at sync. The documents therefore never print a number: they carry
// OFFLINE_ORDER_LABEL in its place, and the receipt payload leaves
// fbr null and token unset. What prints is exactly what was sold,
// marked as what it is: queued on this device.

import { computeBill, type BillInput, type BillResult } from "@asantech/billing";
import type { KotSlipDoc } from "../app/components/PrintSlips.ts";
import type { ReceiptData, TenantSettingsRow } from "./client.ts";
import type { OfflineSaleOp } from "./outbox.ts";

/** The words a queued sale's documents carry instead of an order
 *  number. Short enough for the slip's number cell, plain enough
 *  for any reader: this paper belongs to a sale the device holds. */
export const OFFLINE_ORDER_LABEL = "OFFLINE · QUEUED";

/** The op's snapshots as a billing-engine input — a deliberate
 *  mirror of lib/offline.ts snapshotBillInput (the server's replay
 *  mapping). The two must agree figure-for-figure: if the mapping
 *  ever changes there, it changes here, and the unit tests pin the
 *  agreement on a representative op. */
export function offlineOpBillInput(op: OfflineSaleOp): BillInput {
  return {
    lines: op.lines.map((l) => ({
      name: l.name,
      qty: l.qty,
      basePricePaisa: l.basePricePaisa,
      variantDeltaPaisa: l.variantDeltaPaisa,
      addons: l.addons.map((a) => ({
        name: a.name,
        pricePaisa: a.pricePaisa,
        qty: a.qty,
      })),
      taxRatePercent: l.taxRatePercent,
      taxInclusive: l.taxInclusive === true,
      lineDiscountPaisa: l.lineDiscountPaisa,
      itemId: l.itemId,
      categoryId: l.categoryId ?? null,
      isDeal: l.dealId !== null,
    })),
    campaigns: (op.campaigns ?? []).map((c) => ({
      // Mirror of the server's scrub: a dead/absent campaign id
      // still prices the bill under the zero id.
      id: c.id ?? "00000000-0000-0000-0000-000000000000",
      name: c.name,
      kind: c.kind,
      valuePercent: c.valuePercent ?? null,
      valuePaisa: c.valuePaisa ?? null,
      targetType: c.targetType,
      targetIds: c.targetIds,
    })),
    promotionsStacking: op.promotionsStacking ?? "highest",
    discount: (op.discount as BillInput["discount"]) ?? null,
    discountApprovalGranted: true,
    serviceCharges: op.serviceCharges as BillInput["serviceCharges"],
    servicePercentOverride: op.servicePercentOverride ?? null,
    taxPercentOverride: op.taxPercentOverride ?? null,
    rounding: op.rounding,
    evaluatedAt: op.soldAt,
  };
}

/** The kitchen-slip document for a queued sale. `stationName` is the
 *  caller's best local name (the tenant's default station when it
 *  is known, else "Kitchen") — the device holds no station list,
 *  and the slip stays truthful: one ticket, the whole order.
 *  `reprint` marks documents produced after the send moment (the
 *  queue strip's re-prints), exactly like a server order's. */
export function localSlipDocFromOp(
  op: OfflineSaleOp,
  opts: {
    stationName: string;
    tableName?: string | null;
    reprint?: boolean;
  },
): KotSlipDoc {
  const grouped = op.lines.some((l) => l.kitchenSection !== undefined);
  // Slip prices (owner decision, Oct 23, 2026): the local copies
  // are priced exactly like a server order's — every ticket item
  // carries the billing engine's unit price for its line, computed
  // from the op's own snapshots (the same computeBill the local
  // receipt renders), never the live menu. The fallback mirrors
  // localReceiptFromOp's line mapping exactly, so the slip and
  // the receipt of the same op can never disagree on a price.
  // (Without this the items carried no price at all and every
  // local copy fell into kotItemsTotalPaisa's all-or-nothing
  // priceless fallback — the promotion drill's stop finding.)
  const bill = computeBill(offlineOpBillInput(op));
  return {
    orderId: `local:${op.clientRef}`,
    orderNumber: 0,
    orderLabel: OFFLINE_ORDER_LABEL,
    orderType: op.type,
    tableName: opts.tableName ?? null,
    deliveryAddress: null,
    banner: null,
    reprint: opts.reprint ?? false,
    tickets: [
      {
        stationName: opts.stationName,
        round: 1,
        firedAt: op.soldAt,
        groupByKitchenSection: grouped || undefined,
        items: op.lines.map((l, i) => ({
          qty: l.qty,
          name: l.name,
          variant: l.variantName,
          addons: l.addons.map((a) => ({ name: a.name, qty: a.qty })),
          kitchenSection: l.kitchenSection,
          unitPricePaisa:
            bill.lines[i]?.unitPricePaisa ??
            l.basePricePaisa + l.variantDeltaPaisa,
        })),
      },
    ],
  };
}

/** The receipt header facts a local document needs — the subset of
 *  the tenant settings the receipt payload is built from (the till
 *  holds the full row in its offline snapshot). */
export interface LocalReceiptHeader {
  tenantName: string;
  branchName: string;
  branchAddress: string | null;
  branchPhone: string | null;
  cashierName: string;
  tableName: string | null;
  customerName: string | null;
  customerPhone: string | null;
}

/** The receipt payload for a queued sale, figures recomputed from
 *  the op's snapshots by the billing engine. Status follows the
 *  op: an open/held op renders through the bill path (PreBillSlip
 *  stamps it BILL — NOT A PAID RECEIPT), a paid op through the
 *  receipt path with its queued payments. The caller verifies the
 *  recomputed grand total against op.soldTotals before presenting
 *  (they are built to agree; a disagreement means the snapshot
 *  mapping drifted and the document must not print a lie). */
export function localReceiptFromOp(
  op: OfflineSaleOp,
  header: LocalReceiptHeader,
  settings: TenantSettingsRow | null,
): { receipt: ReceiptData; bill: BillResult } {
  const bill = computeBill(offlineOpBillInput(op));
  const discountTotal = bill.lineDiscountTotalPaisa + bill.discountTotalPaisa;
  const payments = (op.payments ?? []).map((p) => ({
    method: p.name,
    type: p.type,
    amount_paisa: p.amountPaisa,
    tendered_paisa: p.tenderedPaisa,
    change_paisa: Math.max(0, p.tenderedPaisa - p.amountPaisa),
  }));
  const receipt: ReceiptData = {
    tenant_name: header.tenantName,
    branch_name: header.branchName,
    branch_address: header.branchAddress,
    branch_phone: header.branchPhone,
    header: settings?.receipt_header ?? null,
    footer: settings?.receipt_footer ?? null,
    currency_symbol: settings?.currency_symbol ?? "Rs",
    paper_width_mm: settings?.receipt_paper_width_mm ?? 80,
    receipt_language: settings?.receipt_language ?? "english",
    show_tax_breakdown: settings?.receipt_show_tax_breakdown ?? true,
    order_number: 0,
    order_label: OFFLINE_ORDER_LABEL,
    trading_day: op.soldAt.slice(0, 10),
    type: op.type,
    table_name: header.tableName,
    status: op.finalStatus,
    status_label:
      op.finalStatus === "paid"
        ? "PAID · QUEUED TO SYNC"
        : `${op.finalStatus.toUpperCase()} · QUEUED TO SYNC`,
    cashier_name: header.cashierName,
    created_at: op.soldAt,
    paid_at: op.finalStatus === "paid" ? op.soldAt : null,
    lines: op.lines.map((l, i) => {
      const bl = bill.lines[i];
      return {
        name: l.name,
        name_ur: null,
        variant: l.variantName,
        addons: l.addons.map((a) => ({
          id: a.id,
          name: a.name,
          price_paisa: a.pricePaisa,
          qty: a.qty,
        })),
        qty: l.qty,
        unit_price_paisa: bl?.unitPricePaisa ?? l.basePricePaisa + l.variantDeltaPaisa,
        line_discount_paisa: bl?.lineDiscountPaisa ?? l.lineDiscountPaisa,
        line_total_paisa: bl?.netPaisa ?? 0,
        tax_rate_percent: String(bl?.taxRatePercent ?? l.taxRatePercent),
        tax_paisa: bl?.taxPaisa ?? 0,
        kot_round: 1,
      };
    }),
    subtotal_paisa: bill.subtotalPaisa,
    discount:
      discountTotal > 0
        ? {
            // The name the server will store at sync (its own
            // derivation in lib/offline.ts): the bill discount's
            // name, else the campaign naming, else the manual
            // default — so the local bill and the synced record
            // read the same.
            name:
              bill.discount.status !== "none"
                ? bill.discount.name
                : bill.campaigns.applications.length > 0
                  ? bill.campaigns.applications.length === 1
                    ? `Campaign: ${bill.campaigns.applications[0].name}`
                    : `Campaigns: ${bill.campaigns.applications.map((a) => a.name).join(", ")}`.slice(0, 160)
                  : op.discount?.kind === "manual"
                    ? (op.discount.name ?? "Manual discount")
                    : (op.discount?.rule.name ?? null),
            reason: null,
            amount_paisa: discountTotal,
          }
        : null,
    service_charges: bill.serviceCharges.map((c) => ({
      name: c.name,
      amount_paisa: c.amountPaisa,
      ...(c.ratePercent != null ? { rate_percent: c.ratePercent } : {}),
    })),
    service_percent_override: op.servicePercentOverride ?? null,
    tax_percent_override: op.taxPercentOverride ?? null,
    tax_breakdown:
      (settings?.receipt_show_tax_breakdown ?? true)
        ? bill.taxGroups.map((g) => ({
            rate_percent: g.ratePercent,
            taxable_paisa: g.taxablePaisa,
            tax_paisa: g.taxPaisa,
            included_paisa: g.includedPaisa,
          }))
        : null,
    tax_total_paisa: bill.taxTotalPaisa,
    grand_total_paisa: bill.grandTotalPaisa,
    delivery_fee_paisa: 0,
    delivery_address: null,
    customer:
      header.customerName != null
        ? { name: header.customerName, phone: header.customerPhone ?? "" }
        : null,
    payments,
    change_paisa: payments.reduce((a, p) => a + p.change_paisa, 0),
    fbr: null,
  };
  return { receipt, bill };
}
