"use client";

// The ONE read-only order-detail renderer. It displays the canonical
// detail read (GET /api/till/orders/[id] → fetchOrderDetail → OrderRow)
// — the same rows the till stored — so every surface that shows "what
// was in this order" tells the identical story: the Orders board /
// history drawer and the Reports → Orders tab both render through
// here. Hosts pass their operational actions as slots (online
// accept/reject, FBR retry, rider assignment); with no slots the
// view is read-only apart from its own print action.
//
// Printing is built in (not a host slot) so EVERY surface that shows
// an order offers it identically: the action reads the order's
// stored receipt payload (GET /api/till/orders/[id]/receipt — the
// same pure read the till's receipt screen uses) and opens the
// shared slip preview. lib/order-print.ts picks the slip by stored
// status: the unpaid guest-check bill for open/held, the stored
// receipt — STORED FBR number included — for paid and for every
// terminal state (voided / refunded / rejected), whose slip badge
// states that status. A print is a read: it can never allocate an
// FBR number, re-price the bill, or mutate the order.

import { Fragment, useState, type ReactNode } from "react";
import {
  apiGet,
  errorText,
  type OrderRow,
  type ReceiptData,
  type TenantSettingsRow,
} from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import { orderPrintChoice } from "@/lib/order-print";
import { orderTypeLabel } from "@/lib/order-types";
import {
  docTicketReprints,
  KotSlipCopies,
  markDocSlipPrinted,
  markSlipPrinted,
  PreBillSlip,
  recordSlipPrintServer,
  refreshServerPrintMarks,
  SLIP_CHIPS,
  SLIP_TAB_LABELS,
  SlipDocBlock,
  SlipDocTabs,
  SlipOverlay,
  slipPrintKey,
  slipTicketsForOrder,
  type KotSlipDoc,
  type SlipCopyKind,
} from "./PrintSlips";
import { ReceiptSlip } from "./ReceiptView";
import {
  KITCHEN_SET_PARTS,
  UNPAID_BILL_SET_PARTS,
  printBrowserDocSummary,
  printSetSummary,
  printerNamesFromSettings,
  type KotHtmlMeta,
  type KotHtmlTicket,
  type PrinterNames,
} from "@/lib/qz-print";
import { sendBillQz, sendKitchenDocQz } from "@/lib/qz-client";

/** Schema 014: tax extracted from tax-inclusive prices is labelled as
 *  included, never presented as an added charge. Orders stored before
 *  the feature carry no included_paisa and keep the plain label. */
export function taxLabelFor(detail: OrderRow): string {
  const included = (detail.tax_breakdown ?? []).reduce(
    (a, g) => a + (g.included_paisa ?? 0),
    0,
  );
  if (included > 0 && included >= detail.tax_total_paisa) return "Tax (included)";
  if (included > 0) return "Tax (part included)";
  return "Tax";
}

export default function OrderDetailView({
  detail,
  topActions,
  onlineBlock,
  fbrActions,
  footer,
}: {
  detail: OrderRow;
  /** Host actions rendered under the context box, below the view's
   *  own print action (Orders board: Resume & pay in Till). */
  topActions?: ReactNode;
  /** Host replacement for the online-order block (Orders board:
   *  accept / reject controls). Absent → a read-only summary. */
  onlineBlock?: ReactNode;
  /** Host actions inside the FBR block when submission failed
   *  (Orders board: Retry button). */
  fbrActions?: ReactNode;
  /** Host content after the Kitchen section (Orders board: the
   *  delivery-rider assignment select). */
  footer?: ReactNode;
}) {
  // The built-in print action: fetch the order's stored receipt
  // payload once, then preview the slip the stored status calls for.
  const printChoice = orderPrintChoice(detail.status);
  const [printSlip, setPrintSlip] = useState<ReceiptData | null>(null);
  const [printBusy, setPrintBusy] = useState(false);
  const [printError, setPrintError] = useState<string | null>(null);
  // Print-logic perfection (Oct 23, 2026): the receipt payload is
  // ALSO kept as slip meta (metaSlip) after the bill/receipt view
  // closes — the Kitchen Copy overlay that replaces it still needs
  // the tenant/branch/paper facts, and only ONE slip overlay is
  // ever open at a time.
  const [metaSlip, setMetaSlip] = useState<ReceiptData | null>(null);
  // The UNPAID bill's paired kitchen document (paper mode): the
  // bill view presents bill + both kitchen copies (marked REPRINT)
  // as one print set, and its Print produces the whole set.
  const [billKotDoc, setBillKotDoc] = useState<KotSlipDoc | null>(null);
  const [billKotIdx, setBillKotIdx] = useState(0);
  // Slip presentation perfection (Oct 23, 2026): the presented sets
  // show ONE document at a time, tabbed by destination (the bill /
  // receipt leads its set; the kitchen copy leads the kitchen set).
  // Screen-only — Print always prints the whole set.
  const [billDoc, setBillDoc] = useState<"bill" | "kitchen" | "cashier">("bill");
  const [kotCopy, setKotCopy] = useState<"kitchen" | "cashier">("kitchen");

  async function openPrint() {
    setPrintBusy(true);
    setPrintError(null);
    try {
      const data = await apiGet<{ receipt: ReceiptData }>(
        `/api/till/orders/${detail.id}/receipt`,
      );
      setPrintSlip(data.receipt);
      setMetaSlip(data.receipt);
      setBillDoc("bill");
      // Server print record (083): pull the order's server marks
      // into the cache before the paired kitchen copies render —
      // a copy printed on another device shows REPRINT here.
      await refreshPrintMarks();
      // Pair the kitchen copies with an UNPAID bill in paper mode
      // (the order has to be prepared). Paid/terminal orders print
      // their stored receipt alone — a kitchen copy never rides
      // with a paid slip.
      const paper = await loadPaperMode();
      if (printChoice.kind === "bill" && paper) {
        const tickets = slipTicketsForOrder(detail);
        setBillKotDoc(
          tickets.length > 0
            ? {
                orderId: detail.id,
                orderNumber: detail.order_number,
                orderType: detail.type,
                tableName: detail.table_name ?? null,
                deliveryAddress: detail.delivery_address ?? null,
                waiterName: detail.waiter_name ?? null,
                tickets,
                banner: null,
                // REPRINT criterion v2 (Oct 24, 2026): built
                // unmarked — the copies read the device print
                // record at render; a copy is marked only once
                // this device actually printed it.
                reprint: false,
                // Cashier-copy bill totals (Oct 24, 2026): the
                // receipt just read — the same figures as the
                // bill tab beside these copies.
                billTotals: data.receipt,
              }
            : null,
        );
        setBillKotIdx(0);
      } else {
        setBillKotDoc(null);
      }
    } catch (e) {
      setPrintError(errorText(e, "Failed to load the slip"));
    } finally {
      setPrintBusy(false);
    }
  }

  /** The tenant's kitchen mode, read (lazily) alongside the
   *  printer names — a failed read means "not paper" (the bill
   *  prints alone, exactly as before this train). */
  async function loadPaperMode(): Promise<boolean> {
    try {
      const data = await apiGet<{ settings: TenantSettingsRow }>(
        "/api/settings/general",
      );
      setPrinterNames(printerNamesFromSettings(data.settings));
      return data.settings.kitchen_mode === "paper";
    } catch {
      return false;
    }
  }

  // Kitchen print logic row 7: the print view carries the kitchen
  // document too — the Kitchen Copy button presents this order's
  // kitchen slip as its own document (never mixed into the bill's
  // print job). Paper tenants get the two-copy job; the mode is read
  // once, lazily, from the tenant settings (a failed read falls back
  // to the single kitchen copy).
  const [kotDoc, setKotDoc] = useState<KotSlipDoc | null>(null);
  const [kotIdx, setKotIdx] = useState(0);
  const [kotCopies, setKotCopies] = useState<1 | 2>(1);
  // REPRINT criterion v2 (Oct 24, 2026): the print record lives
  // in PrintSlips (device-local, persisted); this counter only
  // forces a re-render after a print is recorded from this view,
  // so a copy still on screen shows its new marking at once.
  const [, setPrintMarkVersion] = useState(0);

  /** Record that kitchen paper was actually PRINTED from this
   *  device (a QZ job sent, or the browser Print action invoked
   *  with the copy as the job's document) — the one fact the
   *  REPRINT mark reads. Presentation never calls this.
   *
   *  Server record (083, Oct 24, 2026): the same marks are POSTed
   *  to the server (recordSlipPrintServer) — best-effort, never
   *  blocking the print; offline they queue for the outbox drain. */
  function recordSlipPrint(
    doc: KotSlipDoc,
    copies: SlipCopyKind[] | "both",
    onlyTicketIdx?: number,
  ) {
    if (onlyTicketIdx != null) {
      const t = doc.tickets[onlyTicketIdx];
      if (!t) return;
      const kinds: SlipCopyKind[] =
        copies === "both" ? ["kitchen", "cashier"] : copies;
      for (const c of kinds) {
        markSlipPrinted(slipPrintKey(t, doc.banner, doc.orderNumber, c));
      }
    } else {
      markDocSlipPrinted(doc, copies);
    }
    void recordSlipPrintServer(doc, copies, onlyTicketIdx);
    setPrintMarkVersion((v) => v + 1);
  }

  /** Pull the order's server print marks into the device cache
   *  (083): a copy printed on ANOTHER device shows REPRINT here.
   *  Called when a slip surface opens; the version bump
   *  re-renders if the merge added a key. */
  async function refreshPrintMarks(): Promise<void> {
    const changed = await refreshServerPrintMarks(detail.id);
    if (changed) setPrintMarkVersion((v) => v + 1);
  }
  // Schema 077: the QZ printer names, read with the same lazy
  // settings fetch — the overlays' Print buttons try direct
  // printing first and fall back to the browser print of the
  // presented document (the same routing rules as the till).
  const [printerNames, setPrinterNames] = useState<PrinterNames>({
    kitchen: null,
    cashier: null,
  });
  const hasLiveTickets = (detail.tickets ?? []).some(
    (t) => t.status !== "cancelled",
  );

  async function openKitchenCopy() {
    const tickets = slipTicketsForOrder(detail);
    if (tickets.length === 0) return;
    // The kitchen overlay needs the receipt payload as its slip
    // meta — normally already loaded by openPrint; fetch it if a
    // host ever offers this action without the print view first.
    // The same payload is the cashier copy's bill-totals source
    // (Oct 24, 2026), so it is captured locally, not only in state.
    let slip = metaSlip;
    if (!slip) {
      try {
        const data = await apiGet<{ receipt: ReceiptData }>(
          `/api/till/orders/${detail.id}/receipt`,
        );
        slip = data.receipt;
        setMetaSlip(data.receipt);
      } catch {
        return;
      }
    }
    const paper = await loadPaperMode();
    // Server print record (083): pull the order's server marks
    // into the cache before the kitchen copies render — a copy
    // printed on another device shows REPRINT here.
    await refreshPrintMarks();
    setKotCopies(paper ? 2 : 1);
    setKotCopy("kitchen");
    setKotDoc({
      orderId: detail.id,
      orderNumber: detail.order_number,
      orderType: detail.type,
      tableName: detail.table_name ?? null,
      deliveryAddress: detail.delivery_address ?? null,
      waiterName: detail.waiter_name ?? null,
      tickets,
      banner: null,
      // REPRINT criterion v2 (Oct 24, 2026): a Kitchen Copy tap
      // presents the copies — it does not mark them. The banner
      // follows the print record: unmarked until the copy was
      // actually printed once, on any device (083).
      reprint: false,
      billTotals: slip,
    });
    setKotIdx(0);
    // One slip overlay at a time: the kitchen document REPLACES
    // the bill/receipt view that launched it — documents never
    // stack, and this overlay never shows the button that
    // opened it.
    setPrintSlip(null);
    setBillKotDoc(null);
  }

  async function ensurePrinterNames(): Promise<PrinterNames> {
    if (printerNames.kitchen || printerNames.cashier) return printerNames;
    try {
      const data = await apiGet<{ settings: TenantSettingsRow }>(
        "/api/settings/general",
      );
      const names = printerNamesFromSettings(data.settings);
      setPrinterNames(names);
      return names;
    } catch {
      return printerNames;
    }
  }

  /** A kitchen document → the pure serializer's shapes (shared by
   *  the paired bill print and the kitchen overlay's own Print). */
  function kotHtmlFor(doc: KotSlipDoc, slip: ReceiptData) {
    const meta: KotHtmlMeta = {
      tenantName: slip.tenant_name,
      branchName: slip.branch_name,
      paperWidthMm: slip.paper_width_mm,
      orderNumber: doc.orderNumber,
      orderType: doc.orderType,
      tableName: doc.tableName,
      deliveryAddress: doc.deliveryAddress,
      waiterName: doc.waiterName ?? null,
    };
    const tickets: KotHtmlTicket[] = doc.tickets.map((t) => ({
      stationName: t.stationName,
      round: t.round,
      firedAt: t.firedAt,
      items: t.items.map((it) => ({
        qty: it.qty,
        name: it.name,
        variant: it.variant ?? null,
        addons: (it.addons ?? []).map((a) => ({ name: a.name, qty: a.qty })),
        unitPricePaisa: it.unitPricePaisa ?? null,
      })),
      // Bill totals (Oct 24, 2026 — cashier copy; Oct 24, 2026
      // kitchen copy too): kotSlipHtml renders them on the
      // CASHIER COPY whenever present, and on the KITCHEN COPY
      // when its lines are priced.
      billTotals: doc.billTotals ?? slip,
    }));
    return { meta, tickets };
  }

  /** The bill/receipt view's Print. A stored RECEIPT (paid or
   *  terminal) always prints alone — a kitchen copy never rides
   *  with a paid slip. An UNPAID bill in paper mode prints its
   *  whole SET in one action (print-logic perfection, Oct 23,
   *  2026): under QZ the bill goes to the cashier printer and the
   *  kitchen copies (REPRINT) to theirs; if the bill went but the
   *  kitchen send failed, the kitchen document opens on screen so
   *  it is never lost; in the browser path the job carries ONLY
   *  the selected tab's document (per-document browser printing,
   *  Oct 23, 2026) — one job, one printer — and the overlay stays
   *  open for the rest of the set. */
  async function printDetailBill() {
    if (!printSlip) return;
    const names = await ensurePrinterNames();
    const outcome = await sendBillQz({
      receipt: printSlip,
      bill: printChoice.kind === "bill",
      names,
    });
    if (outcome !== "sent") {
      // The browser job is a print of what it carries (criterion
      // v2): per-document mode — only the selected tab's document
      // (the bill records nothing; a copy tab records that copy
      // of the shown ticket); a full-set job — both copies.
      if (billKotDoc) {
        if (!names.cashier || !names.kitchen) {
          if (billDoc === "kitchen" || billDoc === "cashier") {
            recordSlipPrint(
              billKotDoc,
              [billDoc],
              Math.min(billKotIdx, billKotDoc.tickets.length - 1),
            );
          }
        } else {
          recordSlipPrint(billKotDoc, "both");
        }
      }
      window.print();
      return;
    }
    if (!billKotDoc) return;
    const { meta, tickets } = kotHtmlFor(billKotDoc, printSlip);
    const kotOutcome = await sendKitchenDocQz({
      meta,
      tickets,
      banner: billKotDoc.banner ?? null,
      names,
      paperMode: true,
      reprint: billKotDoc.reprint ?? false,
      ticketReprints: docTicketReprints(billKotDoc),
    });
    if (kotOutcome === "sent") {
      recordSlipPrint(billKotDoc, "both");
      return;
    }
    // The bill printed; its kitchen copies did not — open that
    // document on screen (replacing this view) rather than
    // losing it.
    setKotCopies(2);
    setKotCopy("kitchen");
    setKotDoc(billKotDoc);
    setKotIdx(0);
    setPrintSlip(null);
    setBillKotDoc(null);
  }

  /** The kitchen document's Print: QZ per the routing plan for the
   *  active ticket; anything else prints from the browser. Either
   *  way the tap IS a print of the active ticket's copy(ies) —
   *  recorded as such (criterion v2): per-document browser mode
   *  carries only the selected copy; a full-set job (or a QZ
   *  send) carries the ticket's copies per the mode. */
  async function printDetailKot() {
    if (!kotDoc || !metaSlip) return;
    const { meta, tickets } = kotHtmlFor(kotDoc, metaSlip);
    const names = await ensurePrinterNames();
    const outcome = await sendKitchenDocQz({
      meta,
      tickets,
      banner: kotDoc.banner ?? null,
      names,
      paperMode: kotCopies === 2,
      onlyTicketIndex: kotIdx,
      reprint: kotDoc.reprint ?? false,
      ticketReprints: docTicketReprints(kotDoc),
    });
    if (outcome === "sent") {
      recordSlipPrint(kotDoc, kotCopies === 2 ? "both" : ["kitchen"], kotIdx);
      return;
    }
    const perDocument = kotCopies === 2 && !names.kitchen;
    recordSlipPrint(
      kotDoc,
      perDocument ? [kotCopy] : kotCopies === 2 ? "both" : ["kitchen"],
      kotIdx,
    );
    window.print();
  }

  // Per-document browser printing (Oct 23, 2026): the same rule as
  // the till, keyed off the same signal the print handlers above
  // plan with — the printer names from the tenant settings (the
  // lazily-read `printerNames` state). An unpaid bill's set routes
  // silently only when the bill's CASHIER name AND the copies'
  // KITCHEN name are both configured; the kitchen document's set
  // needs the KITCHEN name (planKitchenPrint's gate). Without
  // them, a browser print job can reach only one printer, so the
  // overlays below print ONLY the selected tab's document and the
  // header summary names it. Under QZ routing nothing here
  // engages and the full set prints exactly as before.
  const billBrowserDoc =
    !!billKotDoc && (!printerNames.cashier || !printerNames.kitchen);
  const billTabIndex = billDoc === "bill" ? 0 : billDoc === "kitchen" ? 1 : 2;
  const kotBrowserDoc = kotCopies === 2 && !printerNames.kitchen;

  return (
    <>
      <p className="mt-1 text-sm capitalize text-muted">
        {detail.status} · {orderTypeLabel(detail.type)}
        {detail.type === "dine_in" && detail.table_name ? ` · ${detail.table_name}` : ""}
      </p>
      {detail.created_by_name && (
        <p className="mt-1 text-sm text-muted">
          Created by: <strong className="text-ink2">{detail.created_by_name}</strong>
          {" · "}
          {new Date(detail.created_at).toLocaleString()}
        </p>
      )}
      {(detail.guests || detail.order_context) && (
        <div className="mt-2 rounded-xl border border-line bg-raised/60 px-3 py-2 text-sm shadow-sm">
          {detail.guests ? (
            <p>👥 Guests: <strong>{detail.guests}</strong></p>
          ) : null}
          {detail.order_context?.vehicle_number && (
            <p>🚗 Vehicle: <strong>{detail.order_context.vehicle_number}</strong></p>
          )}
          {detail.order_context?.vehicle_token && (
            <p>🎟️ Window token: <strong>{detail.order_context.vehicle_token}</strong></p>
          )}
          {detail.order_context?.pickup_note && (
            <p>🥡 Pickup: {detail.order_context.pickup_note}</p>
          )}
          {detail.handled_by_name && (
            <p>🧑 Handled by: <strong>{detail.handled_by_name}</strong></p>
          )}
          {detail.order_context?.service_type && (
            <p>🛎️ Service: <strong>{detail.order_context.service_type}</strong></p>
          )}
          {detail.context_waiter_name && (
            <p>🍽️ Waiter: <strong>{detail.context_waiter_name}</strong></p>
          )}
        </div>
      )}
      <div>
        <button
          onClick={() => void openPrint()}
          disabled={printBusy}
          className="mt-3 w-full rounded-xl border border-line bg-gradient-to-b from-raised/80 to-panel px-3 py-2.5 text-sm font-medium text-ink2 shadow-sm transition duration-200 brand-ghost-hover hover:text-ink active:scale-[0.98] disabled:opacity-40 disabled:active:scale-100"
          title={
            printChoice.kind === "bill"
              ? "Print the guest check for this unpaid order — stamped BILL, not a paid receipt"
              : "Print this order's stored receipt — the same slip with the same stored FBR invoice number"
          }
        >
          🧾 {printBusy ? "Loading…" : printChoice.label}
        </button>
        {printError && <p className="mt-2 text-sm text-red-300">{printError}</p>}
      </div>
      {topActions}
      {detail.customer && (
        <p className="mt-2 text-sm">
          Customer: <strong>{detail.customer.name}</strong> · {detail.customer.phone}
        </p>
      )}
      {detail.type === "delivery" && (
        <div className="mt-2 rounded-xl border border-line bg-raised/60 px-3 py-2 text-sm shadow-sm">
          <p>📍 {detail.delivery_address ?? "No address recorded"}</p>
          {detail.delivery_lat != null && detail.delivery_lng != null && (
            <p className="mt-1">
              <a
                href={`https://www.google.com/maps?q=${detail.delivery_lat},${detail.delivery_lng}`}
                target="_blank"
                rel="noreferrer"
                className="font-medium text-sky-300 underline transition hover:text-sky-200"
              >
                🗺️ Open customer location in Maps
              </a>
              <span className="text-muted"> — the pin the customer shared with this order</span>
            </p>
          )}
          <p className="mt-1 text-muted">
            {detail.delivery_assignment
              ? detail.delivery_assignment.status === "delivered"
                ? `Delivered by ${detail.delivery_assignment.rider_name ?? "rider"}${detail.delivery_assignment.delivered_at ? ` at ${new Date(detail.delivery_assignment.delivered_at).toLocaleTimeString()}` : ""}`
                : detail.delivery_assignment.status === "picked_up"
                  ? `Picked up by ${detail.delivery_assignment.rider_name ?? "rider"} — out for delivery`
                  : `Assigned to ${detail.delivery_assignment.rider_name ?? "rider"} — awaiting pickup`
              : "No rider assigned yet."}
          </p>
        </div>
      )}
      {detail.bill_requested && detail.status !== "paid" && (
        <p className="mt-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm font-semibold text-red-300 shadow-sm">
          🧾 This table has requested the bill
          {detail.bill_requested_at ? ` (${new Date(detail.bill_requested_at).toLocaleTimeString()})` : ""}
        </p>
      )}
      {detail.source === "online" &&
        (onlineBlock ?? (
          <div className="mt-2 rounded-xl border border-fuchsia-500/25 bg-fuchsia-500/10 px-3 py-2 text-sm shadow-sm">
            <p className="font-semibold text-fuchsia-300">
              🌐 Online order · {detail.online_status === "pending" ? "awaiting confirmation" : detail.online_status}
            </p>
            {detail.online_note && (
              <p className="mt-1 text-fuchsia-300">Note: {detail.online_note}</p>
            )}
            {detail.status === "rejected" && detail.online_reject_reason && (
              <p className="mt-1 text-red-300">Rejected: {detail.online_reject_reason}</p>
            )}
          </div>
        ))}
      {detail.self_status && detail.self_status !== "none" && (
        <div className="mt-2 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-sm shadow-sm">
          <p className="font-semibold text-amber-300">
            🧾 Self order — {detail.staff_self_name ?? "Staff member"}
            {detail.self_status === "pending"
              ? " · awaiting the cashier's confirmation"
              : detail.self_status === "confirmed"
                ? " · confirmed — paid by salary deduction"
                : " · rejected"}
          </p>
          {detail.status === "rejected" && detail.self_reject_reason && (
            <p className="mt-1 text-red-300">Rejected: {detail.self_reject_reason}</p>
          )}
          {detail.self_status === "pending" && (
            <p className="mt-1 text-xs text-amber-300">
              Confirm or reject it from the Staff Self Orders queue on the till.
            </p>
          )}
        </div>
      )}
      <ul className="tnum mt-4 space-y-1 border-t border-line pt-3 text-sm">
        {(detail.items ?? []).map((i) => (
          <Fragment key={i.id}>
            <li className="flex justify-between">
              <span>{i.name_snapshot}{i.variant_name_snapshot ? ` (${i.variant_name_snapshot})` : ""} ×{i.qty}</span>
              <span>{formatPaisa(i.line_total_paisa)}</span>
            </li>
            {(i.addons ?? [])
              .filter((a) => !a.deal_component)
              .map((a, ai) => (
                <li key={`${i.id}-addon-${ai}`} className="flex justify-between pl-4 text-muted">
                  <span>+ {a.name} ×{a.qty}</span>
                  <span>{formatPaisa(a.price_paisa * a.qty)}</span>
                </li>
              ))}
            {(i.addons ?? []).some((a) => a.deal_component) && (
              <li className="pl-4 text-muted">
                includes: {(i.addons ?? []).filter((a) => a.deal_component).map((a) => `${a.qty} × ${a.name}`).join(", ")}
              </li>
            )}
            {i.line_discount_paisa > 0 && (
              <li className="flex justify-between pl-4 text-muted">
                <span>Line discount</span>
                <span>−{formatPaisa(i.line_discount_paisa)}</span>
              </li>
            )}
          </Fragment>
        ))}
      </ul>
      <dl className="tnum mt-4 space-y-1 border-t border-line pt-3 text-sm">
        <div className="flex justify-between"><dt>Subtotal</dt><dd>{formatPaisa(detail.subtotal_paisa)}</dd></div>
        {detail.discount_total_paisa > 0 && (
          <div className="flex justify-between"><dt>Discount{detail.discount_name ? ` (${detail.discount_name})` : ""}</dt><dd>−{formatPaisa(detail.discount_total_paisa)}</dd></div>
        )}
        {detail.service_total_paisa > 0 && (
          <div className="flex justify-between"><dt>Service</dt><dd>{formatPaisa(detail.service_total_paisa)}</dd></div>
        )}
        {(detail.delivery_fee_paisa ?? 0) > 0 && (
          <div className="flex justify-between"><dt>Delivery fee</dt><dd>{formatPaisa(detail.delivery_fee_paisa ?? 0)}</dd></div>
        )}
        <div className="flex justify-between"><dt>{taxLabelFor(detail)}</dt><dd>{formatPaisa(detail.tax_total_paisa)}</dd></div>
        <div className="flex justify-between text-base font-semibold"><dt>Total</dt><dd>{formatPaisa(detail.grand_total_paisa)}</dd></div>
      </dl>
      {detail.fbr_invoice_no && (
        <div className="mt-4 rounded-xl border border-line bg-raised/40 px-3 py-2 text-sm shadow-sm">
          <p>
            FBR invoice: <strong>{detail.fbr_invoice_no}</strong>
            {detail.fbr_status === "test" && (
              <span className="ml-2 rounded-full bg-amber-500/12 px-2 py-0.5 text-xs font-bold text-amber-300 ring-1 ring-inset ring-amber-400/20">TEST MODE</span>
            )}
            {detail.fbr_status === "live" && (
              <span className="ml-2 rounded-full bg-emerald-500/12 px-2 py-0.5 text-xs font-bold text-emerald-300 ring-1 ring-inset ring-emerald-400/20">SUBMITTED ✓</span>
            )}
          </p>
          {detail.fbr_status === "failed" && (
            <div className="mt-2">
              <p className="font-medium text-red-300">
                ⚠ FBR submission FAILED — the sale is complete; only the filing is outstanding.
              </p>
              {detail.fbr_error && <p className="mt-1 text-red-400">{detail.fbr_error}</p>}
              {fbrActions}
            </div>
          )}
        </div>
      )}
      {(detail.payments ?? []).length > 0 && (
        <div className="tnum mt-4 border-t border-line pt-3 text-sm">
          <h3 className="font-medium">Payments</h3>
          {detail.payments.map((p) => (
            <p key={p.id} className="mt-1 flex justify-between">
              <span>{p.method_name_snapshot}</span>
              <span>{formatPaisa(p.amount_paisa)}</span>
            </p>
          ))}
        </div>
      )}
      <div className="mt-4 border-t border-line pt-3 text-sm">
        <h3 className="font-medium">Kitchen</h3>
        {(detail.tickets ?? []).length === 0 && (
          <p className="mt-1 text-muted">No kitchen tickets.</p>
        )}
        {(detail.tickets ?? []).map((t) => (
          <p key={t.id} className="mt-1 flex justify-between">
            <span>{t.station_name} · Round {t.kot_round}</span>
            <span className="capitalize">{t.status}{t.acknowledged_at ? " ✓ ack" : ""}</span>
          </p>
        ))}
      </div>
      {footer}
      {printSlip && (
        <SlipOverlay
          title={printChoice.overlayTitle(printSlip.order_number)}
          onPrint={() => void printDetailBill()}
          printSummary={
            billKotDoc
              ? billBrowserDoc
                ? printBrowserDocSummary(UNPAID_BILL_SET_PARTS, billTabIndex)
                : printSetSummary(UNPAID_BILL_SET_PARTS)
              : printSetSummary(
                  printChoice.kind === "bill"
                    ? [{ label: "Bill", destination: "cashier printer" }]
                    : [{ label: "Receipt", destination: "cashier printer" }],
                )
          }
          onClose={() => {
            setPrintSlip(null);
            setBillKotDoc(null);
          }}
          extraActions={
            hasLiveTickets ? (
              <button
                onClick={() => void openKitchenCopy()}
                className="rounded-xl border border-white/25 bg-white/10 px-3.5 py-2 text-sm font-medium text-white transition hover:bg-white/20"
              >
                Kitchen Copy
              </button>
            ) : undefined
          }
        >
          {/* One document at a time (slip presentation perfection):
              the set tabs by destination, the bill leading. Under
              QZ routing Print sends the whole set; in the browser
              path only the selected document (see SlipDocTabs). */}
          {billKotDoc && billKotDoc.tickets.length > 0 && (
            <SlipDocTabs
              tabs={[
                {
                  id: "bill",
                  label:
                    printChoice.kind === "bill"
                      ? SLIP_TAB_LABELS.bill
                      : SLIP_TAB_LABELS.receipt,
                },
                { id: "kitchen", label: SLIP_TAB_LABELS.kitchenCopy },
                { id: "cashier", label: SLIP_TAB_LABELS.cashierCopy },
              ]}
              active={billDoc}
              onChange={(id) => setBillDoc(id as "bill" | "kitchen" | "cashier")}
            />
          )}
          <SlipDocBlock
            chip={printChoice.kind === "bill" ? SLIP_CHIPS.bill : SLIP_CHIPS.receipt}
            first
            screenHidden={!!billKotDoc && billDoc !== "bill"}
            printHidden={billBrowserDoc && billDoc !== "bill"}
            printActive={billBrowserDoc && billDoc === "bill"}
          >
            {printChoice.kind === "bill" ? (
              <PreBillSlip receipt={printSlip} printTop={!!billKotDoc} />
            ) : (
              <ReceiptSlip receipt={printSlip} />
            )}
          </SlipDocBlock>
          {billKotDoc && billKotDoc.tickets.length > 0 && (
            <>
              {billKotDoc.tickets.length > 1 && billDoc !== "bill" && (
                <div className="no-print mb-3 flex items-center justify-center gap-2">
                  {billKotDoc.tickets.map((t, i) => (
                    <button
                      key={i}
                      onClick={() => setBillKotIdx(i)}
                      className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
                        i === Math.min(billKotIdx, billKotDoc.tickets.length - 1)
                          ? "bg-grad-primary text-white"
                          : "border border-white/25 bg-white/10 text-white hover:bg-white/20"
                      }`}
                    >
                      {t.stationName}
                    </button>
                  ))}
                </div>
              )}
              <KotSlipCopies
                copies={2}
                first={false}
                activeCopy={billDoc === "bill" ? "none" : billDoc}
                printCopy={
                  billBrowserDoc
                    ? billDoc === "bill"
                      ? "none"
                      : billDoc
                    : undefined
                }
                tenantName={printSlip.tenant_name}
                branchName={printSlip.branch_name}
                paperWidthMm={printSlip.paper_width_mm}
                orderNumber={billKotDoc.orderNumber}
                orderType={billKotDoc.orderType}
                tableName={billKotDoc.tableName}
                deliveryAddress={billKotDoc.deliveryAddress}
                waiterName={billKotDoc.waiterName ?? null}
                ticket={
                  billKotDoc.tickets[
                    Math.min(billKotIdx, billKotDoc.tickets.length - 1)
                  ]
                }
                banner={billKotDoc.banner}
                reprint
                billTotals={billKotDoc.billTotals ?? null}
                printTop
              />
            </>
          )}
        </SlipOverlay>
      )}
      {kotDoc && metaSlip && kotDoc.tickets[kotIdx] && (
        <SlipOverlay
          title={`Kitchen copy — order #${kotDoc.orderNumber}`}
          onPrint={() => void printDetailKot()}
          printSummary={
            kotCopies !== 2
              ? printSetSummary([
                  { label: "Kitchen copy", destination: "kitchen printer" },
                ])
              : kotBrowserDoc
                ? printBrowserDocSummary(
                    KITCHEN_SET_PARTS,
                    kotCopy === "kitchen" ? 0 : 1,
                  )
                : printSetSummary(KITCHEN_SET_PARTS)
          }
          onClose={() => setKotDoc(null)}
        >
          {kotDoc.tickets.length > 1 && (
            <div className="no-print mb-3 flex items-center justify-center gap-2">
              {kotDoc.tickets.map((t, i) => (
                <button
                  key={i}
                  onClick={() => setKotIdx(i)}
                  className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
                    i === kotIdx
                      ? "bg-grad-primary text-white"
                      : "border border-white/25 bg-white/10 text-white hover:bg-white/20"
                  }`}
                >
                  {t.stationName}
                </button>
              ))}
            </div>
          )}
          {kotCopies === 2 && (
            <SlipDocTabs
              tabs={[
                { id: "kitchen", label: SLIP_TAB_LABELS.kitchenCopy },
                { id: "cashier", label: SLIP_TAB_LABELS.cashierCopy },
              ]}
              active={kotCopy}
              onChange={(id) => setKotCopy(id as "kitchen" | "cashier")}
            />
          )}
          <KotSlipCopies
            copies={kotCopies}
            activeCopy={kotCopies === 2 ? kotCopy : undefined}
            printCopy={kotBrowserDoc ? kotCopy : undefined}
            tenantName={metaSlip.tenant_name}
            branchName={metaSlip.branch_name}
            paperWidthMm={metaSlip.paper_width_mm}
            orderNumber={kotDoc.orderNumber}
            orderType={kotDoc.orderType}
            tableName={kotDoc.tableName}
            deliveryAddress={kotDoc.deliveryAddress}
            waiterName={kotDoc.waiterName ?? null}
            ticket={kotDoc.tickets[kotIdx]}
            banner={kotDoc.banner}
            reprint={kotDoc.reprint ?? false}
            billTotals={kotDoc.billTotals ?? null}
            printTop
          />
        </SlipOverlay>
      )}
    </>
  );
}
