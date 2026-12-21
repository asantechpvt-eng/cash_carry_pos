"use client";

// GRN detail page (172, Candela C4) — one Goods Receipt Note, fully:
// header depth (invoice/bill/due/payment/comments/PO), the lines grid
// with the R Price column (owner/supervisor only — the server
// withholds retail prices from cashier roles; Margin columns
// removed Nov 27, owner order), PO history, the
// related-operations menu, a draft edit popup, and the GRN printout
// (Standard / Compact templates + preview) with a CSV download.
// (DOE #27) An explicit "Print retail price" toggle controls the
// R Price column on the printout. (DOE #28) "Print labels in GRN
// sequence" deep-links to
// the labels page with the GRN's lines in GRN line order.
// Print isolation follows the labels pattern (LabelsApp): a scoped
// <style> keyed on .retail-grn-print removes everything else only
// when printing, and the Print button is window.print().

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { apiGet, apiPatch, apiPost } from "@/lib/client";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { formatPaisa, paisaToRupeesInput, rupeesToPaisa } from "@/lib/money";
import {
  defaultDiscountValueFromPayload,
  netUnitPriceAfterDefaultDiscount,
} from "@/lib/retail-schemes";
import {
  formatPacks,
  grnEffectiveUnitCostPaisa,
} from "@/lib/retail-stock";
import {
  Card,
  DialogCloseButton,
  EmptyNote,
  ErrorBox,
  Field,
  PageHeader,
  Pill,
  btnCls,
  btnGhostCls,
  inputCls,
  selectCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
  useEscapeClose,
} from "../../../components/ui";
import { demoShopName, demoPoweredBy } from "@/lib/demo-mode";

const GRN_PRINT_CSS = `
@media print {
  @page { size: A4 portrait; margin: 10mm; }
  body:has(.retail-grn-print) *:not(:has(.retail-grn-print)):not(.retail-grn-print):not(.retail-grn-print *) {
    display: none !important;
  }
  body:has(.retail-grn-print) *:has(.retail-grn-print) {
    position: static !important;
    height: auto !important;
    min-height: 0 !important;
    max-height: none !important;
    margin: 0 !important;
    padding: 0 !important;
    transform: none !important;
    overflow: visible !important;
    background: transparent !important;
    box-shadow: none !important;
  }
  .retail-grn-print { display: block !important; color: #000 !important; background: #fff !important; }
  .retail-grn-print table { width: 100%; border-collapse: collapse; font-size: 12px; }
  .retail-grn-print th, .retail-grn-print td { border: 1px solid #999; padding: 4px 6px; text-align: left; }
  .retail-grn-print th.num, .retail-grn-print td.num { text-align: right; }
}
@media screen {
  .retail-grn-print { background: #fff; color: #111; border-radius: 12px; padding: 20px; }
  .retail-grn-print table { width: 100%; border-collapse: collapse; font-size: 13px; }
  .retail-grn-print th, .retail-grn-print td { border: 1px solid #ddd; padding: 5px 8px; text-align: left; }
  .retail-grn-print th.num, .retail-grn-print td.num { text-align: right; }
}
`;

interface GrnItem {
  id: string;
  product_id: string | null;
  product_name: string | null;
  qty: number;
  cost_paisa: number;
  batch_no: string | null;
  expiry_date: string | null;
  /** Manufacturing date (owner Dec 12, 2026 sticker MFG). */
  mfg_date: string | null;
  discount_percent: number | null;
  discount_paisa: number;
  purchase_tax_percent: number | null;
  purchase_tax_paisa: number;
  landed_cost_paisa: number;
  comment: string | null;
}
interface Grn {
  id: string;
  grn_no: string;
  supplier_name: string;
  supplier_id: string | null;
  branch_id?: string | null;
  status: string;
  total_cost_paisa: number;
  grand_total_paisa: number;
  invoice_no: string | null;
  invoice_amount_paisa: number | null;
  bill_no: string | null;
  bill_date: string | null;
  due_date: string | null;
  payment_mode: string | null;
  comments: string | null;
  po_id: string | null;
  loading_expense_paisa: number;
  freight_expense_paisa: number;
  other_expense_paisa: number;
  discount_total_paisa: number;
  purchase_tax_total_paisa: number;
  advance_tax_percent: number | null;
  advance_tax_paisa: number;
  adj_amount_paisa: number;
  received_by: string | null;
  received_at: string | null;
  /** (180) Who posted the GRN / when — null until posted. */
  posted_by: string | null;
  posted_at: string | null;
  created_at: string;
  items: GrnItem[];
}
interface LineInfo {
  product_id: string;
  name: string;
  sku: string;
  base_unit: string;
  retail_price_paisa: number | null;
  /** (owner Dec 6) The standing Default Discount — the R Price
   *  column shows the price the customer actually pays. */
  default_discount?:
    | { type: "flat_off"; amount_paisa: number }
    | { type: "percent_off"; percent: number }
    | null;
  on_hand_qty: number;
  avg_cost_paisa: number | null;
  packs: { unit_name: string; factor_to_base: number }[];
}

/** (owner Dec 6) The R Price a GRN line shows: net of the item's
 *  Default Discount. */
function netRetailPaisa(info: LineInfo | undefined): number | null {
  if (!info || info.retail_price_paisa === null || info.retail_price_paisa === undefined) {
    return null;
  }
  return netUnitPriceAfterDefaultDiscount(
    info.retail_price_paisa,
    defaultDiscountValueFromPayload(info.default_discount),
  );
}
interface ReturnableLine {
  id: string;
  product_id: string;
  qty: number;
  cost_paisa: number;
  batch_no: string | null;
  expiry_date: string | null;
  product_name: string;
  product_sku: string;
  base_unit: string;
  returned_qty: number;
  draft_qty: number;
  remaining_qty: number;
}
interface ReturnableResponse {
  grn: { id: string; grn_no: string; supplier_id: string | null; supplier_name: string; status: string };
  items: ReturnableLine[];
}

interface PoHistory {
  linked_po: { id: string; po_no: string; status: string; supplier_name: string; total_cost_paisa: number } | null;
  prior_supplier_grns: { id: string; grn_no: string; status: string; total_cost_paisa: number; grand_total_paisa: number; created_at: string }[];
  last_costs: { product_id: string; cost_paisa: number; grn_no: string; received_at: string | null }[];
}
interface DetailResponse {
  grn: Grn;
  po_history: PoHistory | null;
  line_info: Record<string, LineInfo>;
  can_view_margin: boolean;
}

const RELATED_OPS: { label: string; href: string; note: string }[] = [
  { label: "Supplier", href: "/retail/suppliers", note: "Supplier & records" },
  { label: "PO", href: "/retail/purchase-orders", note: "Draft / approve / receive POs" },
  { label: "Purchase Return", href: "/retail/stock/movement", note: "Returns are listed in the movement log" },
  { label: "Goods Receipts", href: "/retail/stock", note: "Stock screen & GRN Hold" },
  { label: "Product Definition", href: "/retail/products", note: "Catalog & product master" },
  { label: "Item BarCode Printing", href: "/retail/stock/label-templates", note: "Sticker templates — print labels for these products" },
  { label: "System Configuration", href: "/retail/settings", note: "Retail settings" },
  { label: "Users", href: "/retail/users", note: "Users & access matrix" },
];

function fmtDate(value: string | null): string {
  if (!value) return "—";
  const d = new Date(value.includes("T") ? value : `${value}T00:00:00`);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleDateString("en-PK");
}

export default function GrnDetailApp() {
  const router = useRouter();
  // Close (✕) — the screen's one clear exit (owner Dec 2: no
  // close option on the purchase screens; the arrow dumped him
  // on Stock). Returns to the Goods Received Note list. The ←
  // stays the sidebar toggle (owner rule Nov 9).
  const closeToGrnList = (
    <DialogCloseButton
      onClose={() => router.push("/retail/purchases")}
      label="Close — back to Goods Received Notes"
    />
  );
  const searchParams = useSearchParams();
  const id = searchParams.get("id") ?? "";
  const [data, setData] = useState<DetailResponse | null>(null);
  const [shopName, setShopName] = useState(demoShopName("AsanTech Retail"));
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [template, setTemplate] = useState<"standard" | "compact">("standard");
  // (DOE #27) Explicit "Print Retail Price" toggle for the
  // printout. On by default for roles that may see retail prices, so the
  // current printout is unchanged until the user turns it off.
  const [printRetailPrice, setPrintRetailPrice] = useState(true);
  const [editOpen, setEditOpen] = useState(false);
  // Edit GRN popup (owner Dec 6): Esc closes it — never mid-save.
  useEscapeClose(editOpen, () => {
    if (!busy) setEditOpen(false);
  });
  const [editError, setEditError] = useState<string | null>(null);

  // (211) Return items to the supplier — from this posted GRN.
  // Only a posted GRN has stock to return; the popup shows what
  // is still returnable per line (received − already returned)
  // and requires a reason. Owner/supervisor only (canViewMargin
  // is exactly that gate); the API enforces it again.
  const [returnOpen, setReturnOpen] = useState(false);
  useEscapeClose(returnOpen, () => {
    if (!returnBusy) setReturnOpen(false);
  });
  const [returnable, setReturnable] = useState<ReturnableResponse | null>(null);
  const [returnQtys, setReturnQtys] = useState<Record<string, string>>({});
  const [returnReason, setReturnReason] = useState("");
  const [returnError, setReturnError] = useState<string | null>(null);
  const [returnBusy, setReturnBusy] = useState(false);
  const [createdReturn, setCreatedReturn] = useState<{ id: string; return_no: string; status: string; total_claim_paisa: number } | null>(null);

  async function openReturn() {
    if (!grn) return;
    setReturnOpen(true);
    setReturnError(null);
    setCreatedReturn(null);
    setReturnQtys({});
    setReturnReason("");
    try {
      const res = await apiGet<ReturnableResponse>(`/api/retail/grns/${grn.id}/returnable`);
      setReturnable(res);
    } catch (e) {
      setReturnError((e as Error).message);
    }
  }

  async function createReturn() {
    if (!grn || !returnable) return;
    const items = returnable.items
      .map((line) => ({ line, qty: Number(returnQtys[line.id] ?? "") }))
      .filter((x) => x.qty > 0)
      .map((x) => ({ productId: x.line.product_id, grnItemId: x.line.id, qty: x.qty }));
    if (items.length === 0) { setReturnError("Enter a quantity above 0 on at least one line."); return; }
    if (!returnReason.trim()) { setReturnError("Reason is required — why is this stock going back?"); return; }
    setReturnBusy(true);
    setReturnError(null);
    try {
      const res = await apiPost<{ purchaseReturn: { id: string; return_no: string; status: string; total_claim_paisa: number } }>(
        "/api/retail/purchase-returns",
        { supplierName: grn.supplier_name, supplierId: grn.supplier_id ?? undefined, reason: returnReason.trim(), grnId: grn.id, items },
      );
      setCreatedReturn(res.purchaseReturn);
    } catch (e) {
      setReturnError((e as Error).message);
    } finally {
      setReturnBusy(false);
    }
  }

  async function sendReturn() {
    if (!createdReturn) return;
    if (!confirm("Send this return to the supplier? The stock will be deducted and the claim amount will stand against the supplier.")) return;
    setReturnBusy(true);
    setReturnError(null);
    try {
      const res = await apiPost<{ purchaseReturn: { id: string; return_no: string; status: string; total_claim_paisa: number } }>(
        `/api/retail/purchase-returns/${createdReturn.id}/send`,
        {},
      );
      setCreatedReturn(res.purchaseReturn);
      setReloadKey((k) => k + 1);
    } catch (e) {
      setReturnError((e as Error).message);
    } finally {
      setReturnBusy(false);
    }
  }

  // Edit form state (drafts only).
  const [eInvoiceNo, setEInvoiceNo] = useState("");
  const [eInvoiceAmountRs, setEInvoiceAmountRs] = useState("");
  const [eBillNo, setEBillNo] = useState("");
  const [eBillDate, setEBillDate] = useState("");
  const [eDueDate, setEDueDate] = useState("");
  const [ePaymentMode, setEPaymentMode] = useState("");
  const [eComments, setEComments] = useState("");
  const [eLoadingRs, setELoadingRs] = useState("");
  const [eFreightRs, setEFreightRs] = useState("");
  const [eOtherRs, setEOtherRs] = useState("");
  const [eAdvPct, setEAdvPct] = useState("");
  const [eAdvRs, setEAdvRs] = useState("");
  const [eAdjRs, setEAdjRs] = useState("");
  const [eCommentsByLine, setECommentsByLine] = useState<Record<string, string>>({});
  const [eQtyByLine, setEQtyByLine] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!id) return;
    let live = true;
    (async () => {
      try {
        const res = await apiGet<DetailResponse>(`/api/retail/grns/${id}`);
        if (live) setData(res);
      } catch (e) {
        if (live) setError((e as Error).message);
      }
      try {
        const me = await apiGet<{ tenant: { name: string } | null }>("/api/me");
        if (live && me.tenant?.name) setShopName(me.tenant.name);
      } catch { /* shop name falls back to the default */ }
    })();
    return () => { live = false; };
  }, [id, reloadKey]);

  const grn = data?.grn ?? null;
  const canViewMargin = data?.can_view_margin ?? false;
  const landedTotal = grn ? grn.loading_expense_paisa + grn.freight_expense_paisa + grn.other_expense_paisa : 0;

  const lineRows = useMemo(() => {
    if (!grn || !data) return [];
    return grn.items.map((item) => {
      const info = item.product_id ? data.line_info[item.product_id] : undefined;
      const effCost = grnEffectiveUnitCostPaisa({
        qty: item.qty,
        cost_paisa: item.cost_paisa,
        discount_paisa: item.discount_paisa,
        landed_paisa: item.landed_cost_paisa,
      });
      return {
        item,
        info: info ?? undefined,
        gross: Math.round(item.qty * item.cost_paisa),
        effCost,
        lastCost: data.po_history?.last_costs.find((c) => c.product_id === item.product_id) ?? null,
      };
    });
  }, [grn, data]);

  function openEdit() {
    if (!grn) return;
    setEInvoiceNo(grn.invoice_no ?? "");
    setEInvoiceAmountRs(grn.invoice_amount_paisa === null ? "" : paisaToRupeesInput(grn.invoice_amount_paisa));
    setEBillNo(grn.bill_no ?? "");
    setEBillDate(grn.bill_date ?? "");
    setEDueDate(grn.due_date ?? "");
    setEPaymentMode(grn.payment_mode ?? "");
    setEComments(grn.comments ?? "");
    setELoadingRs(grn.loading_expense_paisa ? paisaToRupeesInput(grn.loading_expense_paisa) : "");
    setEFreightRs(grn.freight_expense_paisa ? paisaToRupeesInput(grn.freight_expense_paisa) : "");
    setEOtherRs(grn.other_expense_paisa ? paisaToRupeesInput(grn.other_expense_paisa) : "");
    setEAdvPct(grn.advance_tax_percent === null ? "" : String(grn.advance_tax_percent));
    setEAdvRs(grn.advance_tax_paisa ? paisaToRupeesInput(grn.advance_tax_paisa) : "");
    setEAdjRs(grn.adj_amount_paisa ? paisaToRupeesInput(grn.adj_amount_paisa) : "");
    const byLine: Record<string, string> = {};
    const qtyByLine: Record<string, string> = {};
    for (const item of grn.items) {
      byLine[item.id] = item.comment ?? "";
      qtyByLine[item.id] = String(item.qty);
    }
    setECommentsByLine(byLine);
    setEQtyByLine(qtyByLine);
    setEditError(null);
    setEditOpen(true);
  }

  async function saveEdit() {
    if (!grn) return;
    setBusy(true);
    setEditError(null);
    try {
      await apiPatch<{ grn: Grn }>(`/api/retail/grns/${grn.id}`, {
        invoiceNo: eInvoiceNo.trim() || null,
        invoiceAmountPaisa: eInvoiceAmountRs.trim() === "" ? null : (rupeesToPaisa(eInvoiceAmountRs) ?? 0),
        billNo: eBillNo.trim() || null,
        billDate: eBillDate || null,
        dueDate: eDueDate || null,
        paymentMode: ePaymentMode || null,
        comments: eComments.trim() || null,
        loadingExpensePaisa: rupeesToPaisa(eLoadingRs) ?? 0,
        freightExpensePaisa: rupeesToPaisa(eFreightRs) ?? 0,
        otherExpensePaisa: rupeesToPaisa(eOtherRs) ?? 0,
        advanceTaxPercent: eAdvPct.trim() === "" ? null : Number(eAdvPct),
        // A qty edit with an advance-tax % set lets the server
        // recompute the Rs amount from the edited goods total.
        advanceTaxPaisa:
          eAdvPct.trim() !== "" &&
          grn.items.some((item) => Number(eQtyByLine[item.id]) !== item.qty)
            ? undefined
            : eAdvRs.trim() === ""
              ? null
              : (rupeesToPaisa(eAdvRs) ?? 0),
        adjAmountPaisa: eAdjRs.trim() === "" ? null : (rupeesToPaisa(eAdjRs) ?? 0),
        items: grn.items.map((item) => ({
          id: item.id,
          qty: Number(eQtyByLine[item.id]),
          comment: (eCommentsByLine[item.id] ?? "").trim() || null,
        })),
      });
      setEditOpen(false);
      setReloadKey((k) => k + 1);
    } catch (e) {
      setEditError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function receiveDraft() {
    if (!grn) return;
    setBusy(true);
    setError(null);
    try {
      await apiPost(`/api/retail/grns/${grn.id}/receive`, {
        locationId: postLocationId || null,
      });
      setReloadKey((k) => k + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // Receive is ONE flow (audit Dec 15): it adds the stock and moves
  // the supplier payable. The receiving location defaults to the
  // GRN branch's main store and stays editable in the picker.
  const [branchScoped, setBranchScoped] = useState(false);
  const [locations, setLocations] = useState<{ id: string; name: string; kind?: string; branch_id?: string | null; branch_name: string | null; is_active: boolean }[]>([]);
  const [postLocationId, setPostLocationId] = useState("");

  useEffect(() => {
    if (!grn || (grn.status !== "draft" && grn.status !== "received")) return;
    let live = true;
    (async () => {
      try {
        const me = await apiGet<{ businessType?: string }>("/api/me");
        // Retail is branch-scoped too since Dec 8, 2026 (Branch
        // Switcher) — the server refuses a location-free post for
        // retail, so the picker must show there as well.
        const scoped =
          me.businessType === "bakery" ||
          me.businessType === "department_store" ||
          me.businessType === "retail";
        if (!live) return;
        setBranchScoped(scoped);
        if (scoped) {
          const locs = await apiGet<{ locations: { id: string; name: string; kind?: string; branch_id?: string | null; branch_name: string | null; is_active: boolean }[] }>("/api/retail/locations");
          const active = (locs.locations ?? []).filter((l) => l.is_active);
          if (!live) return;
          setLocations(active);
          // Default: the GRN branch's main store (editable).
          const ownBranch = grn.branch_id
            ? active.filter((l) => l.branch_id === grn.branch_id)
            : active;
          const mainStore =
            ownBranch.find((l) => l.kind === "store" && l.name.startsWith("Main Store")) ??
            ownBranch.find((l) => l.kind === "store") ??
            ownBranch[0];
          if (mainStore) setPostLocationId(mainStore.id);
        }
      } catch {
        /* location picker stays hidden — the API enforces the rule */
      }
    })();
    return () => {
      live = false;
    };
  }, [grn?.status, grn?.id, grn?.branch_id]);

  async function postReceived() {
    if (!grn) return;
    setBusy(true);
    setError(null);
    try {
      await apiPost(
        `/api/retail/grns/${grn.id}/receive`,
        branchScoped ? { locationId: postLocationId || null } : {},
      );
      setReloadKey((k) => k + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function downloadCsv() {
    if (!grn) return;
    const esc = (v: string | number | null) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows: string[][] = [
      ["Goods Receipt Note", grn.grn_no],
      ["Supplier", grn.supplier_name],
      ["Status", grn.status],
      ["Invoice No.", grn.invoice_no ?? ""],
      ["Invoice Amount (Rs)", grn.invoice_amount_paisa === null ? "" : String(grn.invoice_amount_paisa / 100)],
      ["Due Date", grn.due_date ?? ""],
      ["Payment Mode", grn.payment_mode ?? ""],
      [],
      ["Product", "Product Code", "Batch", "MFG", "Expiry", "Unit Qty", "Cost (Rs)", "Discount (Rs)", "Purchase Tax (Rs)", "Effective Cost (Rs)", "Total Amt (Rs)", "Comments"],
      ...lineRows.map((r) => [
        r.info?.name ?? r.item.product_name ?? r.item.product_id ?? "Deleted product",
        r.info?.sku ?? "",
        r.item.batch_no ?? "",
        r.item.mfg_date ?? "",
        r.item.expiry_date ?? "",
        String(r.item.qty),
        String(r.item.cost_paisa / 100),
        String(r.item.discount_paisa / 100),
        String(r.item.purchase_tax_paisa / 100),
        String(r.effCost / 100),
        String((r.gross - r.item.discount_paisa) / 100),
        r.item.comment ?? "",
      ]),
      [],
      ["Goods Total (Rs)", String(grn.total_cost_paisa / 100)],
      ["Landed Cost (Rs)", String(landedTotal / 100)],
      ["Purchase Tax (Rs)", String(grn.purchase_tax_total_paisa / 100)],
      ["Advance Tax (Rs)", String(grn.advance_tax_paisa / 100)],
      ["Adjustment (Rs)", String(grn.adj_amount_paisa / 100)],
      ["Grand Total (Rs)", String(grn.grand_total_paisa / 100)],
    ];
    const csv = rows.map((r) => r.map(esc).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${grn.grn_no}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  if (!id) {
    return (
      <div className="retail-neat retail-fit space-y-4">
        <PageHeader title="Goods Receipt Note" subtitle="No GRN selected." back={{ href: "/retail/stock", label: "Stock", iconOnly: true }} actions={closeToGrnList} />
        <div className="retail-scroll space-y-4">
          <EmptyNote>Open a GRN from the Stock screen to see its detail.</EmptyNote>
        </div>
      </div>
    );
  }
  if (error) {
    return (
      <div className="retail-neat retail-fit space-y-4">
        <PageHeader title="Goods Receipt Note" subtitle="Could not load this GRN." back={{ href: "/retail/stock", label: "Stock", iconOnly: true }} actions={closeToGrnList} />
        <div className="retail-scroll space-y-4">
          <ErrorBox error={error} onDismiss={() => setError(null)} />
        </div>
      </div>
    );
  }
  if (!grn || !data) {
    return (
      <div className="retail-neat retail-fit space-y-4">
        <PageHeader title="Goods Receipt Note" subtitle="Loading…" back={{ href: "/retail/stock", label: "Stock", iconOnly: true }} actions={closeToGrnList} />
        <div className="retail-scroll space-y-4">
          <p className="text-sm text-muted">Loading the GRN…</p>
        </div>
      </div>
    );
  }

  // (DOE #27) R Price prints when the role may see it AND the
  // toggle is on — in either template.
  const showRetailPrice = canViewMargin && printRetailPrice;
  const invoiceDiff =
    grn.invoice_amount_paisa === null ? null : grn.invoice_amount_paisa - grn.grand_total_paisa;

  return (
    <div className="retail-neat retail-fit space-y-4">
      <style>{GRN_PRINT_CSS}</style>
      <PageHeader
        title={`Goods Receipt Note — ${grn.grn_no}`}
        subtitle={`${grn.supplier_name} · ${grn.status === "posted" ? `Posted ${fmtDate(grn.posted_at)}` : grn.status === "received" ? `Received ${fmtDate(grn.received_at)} — stock not added yet, press Receive` : "Draft — stock not added yet"}`}
        back={{ href: "/retail/stock", label: "Stock", iconOnly: true }}
        actions={closeToGrnList}
      />
      <div className="retail-scroll space-y-4">
      <ErrorBox error={error} onDismiss={() => setError(null)} />

      <div className="flex flex-wrap gap-2">
        {(grn.status === "draft" || grn.status === "received") && (
          <>
            {branchScoped && locations.length > 0 && (
              <select className={selectCls} value={postLocationId} onChange={(e) => setPostLocationId(e.target.value)} aria-label="Receiving location">
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}{l.branch_name ? ` · ${l.branch_name}` : ""}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              className={btnCls}
              onClick={() => void (grn.status === "draft" ? receiveDraft() : postReceived())}
              disabled={busy}
            >
              {busy ? "Receiving…" : "Receive (Add Stock)"}
            </button>
            {grn.status === "draft" && (
              <button type="button" className={btnGhostCls} onClick={openEdit}>Edit Details</button>
            )}
          </>
        )}
        <select className={selectCls} value={template} onChange={(e) => setTemplate(e.target.value as "standard" | "compact")} aria-label="Print template">
          <option value="standard">Standard</option>
          <option value="compact">Custom Templates</option>
        </select>
        <label className="flex items-center gap-2 text-sm text-muted">
          <input
            type="checkbox"
            checked={printRetailPrice}
            disabled={!canViewMargin}
            onChange={(e) => setPrintRetailPrice(e.target.checked)}
            className="h-5 w-5"
          />
          Print retail price
        </label>
        {!canViewMargin && <span className="text-xs text-muted">Retail prices are hidden for your role.</span>}
        <button type="button" className={btnCls} onClick={() => window.print()}>Print GRN</button>
        <button type="button" className={btnGhostCls} onClick={downloadCsv}>Download CSV</button>
        {/* (DOE #28) Labels for this GRN, printed in GRN line
            sequence order — the order the lines appear on the GRN. */}
        <Link href={`/retail/stock/label-templates?grn=${grn.id}`} className={btnCls}>
          Print Labels
        </Link>
        {/* (211) Return stock to the supplier from this GRN — only
            once it is posted (received-only GRNs hold no stock). */}
        {grn.status === "posted" && canViewMargin && (
          <button type="button" className={btnGhostCls} onClick={() => void openReturn()}>
            Return items to supplier
          </button>
        )}
      </div>

      <Card title="GRN Details">
        <div className="grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
          <p><span className="text-muted">Supplier:</span> <strong className="text-ink">{grn.supplier_name}</strong></p>
          <p><span className="text-muted">Status:</span> <Pill tone={grn.status === "posted" ? "green" : "amber"}>{grn.status === "posted" ? "Posted" : grn.status === "received" ? "Received — stock not added yet" : "Draft (Held)"}</Pill></p>
          <p><span className="text-muted">Created:</span> <strong className="text-ink">{fmtDate(grn.created_at)}</strong></p>
          <p><span className="text-muted">Invoice no.:</span> <strong className="text-ink">{grn.invoice_no ?? "—"}</strong></p>
          <p><span className="text-muted">Invoice amount:</span> <strong className="text-ink">{grn.invoice_amount_paisa === null ? "—" : formatPaisa(grn.invoice_amount_paisa)}</strong></p>
          <p><span className="text-muted">Bill no. / date:</span> <strong className="text-ink">{grn.bill_no ?? "—"}{grn.bill_date ? ` · ${fmtDate(grn.bill_date)}` : ""}</strong></p>
          <p><span className="text-muted">Due date:</span> <strong className="text-ink">{fmtDate(grn.due_date)}</strong></p>
          <p><span className="text-muted">Payment mode:</span> <strong className="text-ink">{grn.payment_mode === "cash" ? "Cash" : grn.payment_mode === "credit" ? "Credit" : "—"}</strong></p>
          {grn.po_id && <p><span className="text-muted">Purchase order:</span> <Link href="/retail/purchase-orders" className="font-medium text-emerald-300 hover:underline">{data.po_history?.linked_po?.po_no ?? grn.po_id}</Link></p>}
          {grn.comments && <p className="sm:col-span-2 lg:col-span-3"><span className="text-muted">Comments:</span> <strong className="text-ink">{grn.comments}</strong></p>}
        </div>
        <div className="mt-4 space-y-1 border-t border-line pt-4 text-sm">
          <p className="flex justify-between"><span className="text-muted">Goods total</span> <strong className="text-ink">{formatPaisa(grn.total_cost_paisa)}</strong></p>
          {grn.discount_total_paisa > 0 && <p className="flex justify-between"><span className="text-muted">Discount</span> <strong className="text-ink">− {formatPaisa(grn.discount_total_paisa)}</strong></p>}
          {landedTotal > 0 && <p className="flex justify-between"><span className="text-muted">Landed cost (loading {formatPaisa(grn.loading_expense_paisa)} · freight {formatPaisa(grn.freight_expense_paisa)} · other {formatPaisa(grn.other_expense_paisa)})</span> <strong className="text-ink">+ {formatPaisa(landedTotal)}</strong></p>}
          {grn.purchase_tax_total_paisa > 0 && <p className="flex justify-between"><span className="text-muted">Purchase tax</span> <strong className="text-ink">+ {formatPaisa(grn.purchase_tax_total_paisa)}</strong></p>}
          {grn.advance_tax_paisa > 0 && <p className="flex justify-between"><span className="text-muted">Advance tax{grn.advance_tax_percent !== null ? ` (${grn.advance_tax_percent}%)` : ""}</span> <strong className="text-ink">+ {formatPaisa(grn.advance_tax_paisa)}</strong></p>}
          {grn.adj_amount_paisa !== 0 && <p className="flex justify-between"><span className="text-muted">Adjustment</span> <strong className="text-ink">{grn.adj_amount_paisa > 0 ? "+ " : "− "}{formatPaisa(Math.abs(grn.adj_amount_paisa))}</strong></p>}
          <p className="flex justify-between border-t border-line pt-2 text-base font-semibold text-ink"><span>Grand total</span> <span>{formatPaisa(grn.grand_total_paisa)}</span></p>
          {invoiceDiff !== null && invoiceDiff !== 0 && (
            <p className="text-xs text-amber-200">Invoice amount differs from the computed grand total by {formatPaisa(Math.abs(invoiceDiff))} — check the supplier&apos;s bill.</p>
          )}
          <p className="text-xs text-muted">Landed cost is part of the batch cost (average cost includes it); purchase and advance tax are shown on the bill but are not part of the cost.</p>
        </div>
      </Card>

      <Card title={`Lines (${grn.items.length})`}>
        <div className={tableWrapCls}>
          <table className="w-full text-sm">
            <thead className={theadCls}>
              <tr>
                <th className={thCls}>Product</th>
                <th className={thCls}>Batch</th>
                <th className={thCls}>MFG</th>
                <th className={thCls}>Expiry</th>
                <th className={thNumCls}>Unit Qty</th>
                <th className={thCls}>Pack</th>
                <th className={thNumCls}>Cost</th>
                <th className={thNumCls}>Discount</th>
                <th className={thNumCls}>Purchase Tax</th>
                <th className={thNumCls}>Eff. Cost</th>
                {canViewMargin && <th className={thNumCls}>R Price</th>}
                <th className={thNumCls}>Total Amt</th>
                <th className={thCls}>On Hand</th>
                <th className={thCls}>Average Cost (Unit)</th>
              </tr>
            </thead>
            <tbody>
              {lineRows.map((r) => (
                <tr key={r.item.id} className={`border-t border-line ${trCls}`}>
                  <td className={tdCls}>
                    <span className="font-medium text-ink">{r.info?.name ?? r.item.product_name ?? r.item.product_id ?? "Deleted product"}</span>
                    <span className="block text-xs text-muted">{r.info?.sku ?? ""}</span>
                    {r.item.comment && <span className="block text-xs text-muted">{r.item.comment}</span>}
                    {r.lastCost && <span className="block text-xs text-muted">Last posted cost {formatPaisa(r.lastCost.cost_paisa)} ({r.lastCost.grn_no})</span>}
                  </td>
                  <td className={tdCls}>{r.item.batch_no?.trim() || "No batch"}</td>
                  <td className={tdCls}>{r.item.mfg_date ?? "—"}</td>
                  <td className={tdCls}>{r.item.expiry_date ?? "—"}</td>
                  <td className={tdNumCls}>{r.item.qty} {r.info?.base_unit ?? ""}</td>
                  <td className={tdCls}>{r.info ? formatPacks(r.info.packs) : "—"}</td>
                  <td className={tdNumCls}>{formatPaisa(r.item.cost_paisa)}</td>
                  <td className={tdNumCls}>{r.item.discount_paisa > 0 ? formatPaisa(r.item.discount_paisa) : "—"}</td>
                  <td className={tdNumCls}>{r.item.purchase_tax_paisa > 0 ? formatPaisa(r.item.purchase_tax_paisa) : "—"}</td>
                  <td className={tdNumCls}>{formatPaisa(r.effCost)}</td>
                  {canViewMargin && <td className={tdNumCls}>{netRetailPaisa(r.info) === null ? "—" : formatPaisa(netRetailPaisa(r.info) as number)}</td>}
                  <td className={tdNumCls}>{formatPaisa(r.gross - r.item.discount_paisa)}</td>
                  <td className={tdCls}>{r.info ? `${r.info.on_hand_qty} ${r.info.base_unit}` : "—"}</td>
                  <td className={tdCls}>{r.info?.avg_cost_paisa === null || r.info?.avg_cost_paisa === undefined ? "—" : formatPaisa(r.info.avg_cost_paisa)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {data.po_history && (
        <Card title="Purchase Order History">
          {data.po_history.linked_po ? (
            <p className="text-sm">
              <span className="text-muted">Linked purchase order:</span>{" "}
              <Link href="/retail/purchase-orders" className="font-medium text-emerald-300 hover:underline">
                {data.po_history.linked_po.po_no}
              </Link>{" "}
              <span className="text-muted">· {data.po_history.linked_po.status} · {formatPaisa(data.po_history.linked_po.total_cost_paisa)}</span>
            </p>
          ) : (
            <p className="text-sm text-muted">This GRN was not raised from a purchase order.</p>
          )}
          {data.po_history.prior_supplier_grns.length > 0 ? (
            <div className={`mt-3 ${tableWrapCls}`}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Prior GRN</th>
                    <th className={thCls}>Status</th>
                    <th className={thNumCls}>Goods Total</th>
                    <th className={thNumCls}>Grand Total</th>
                    <th className={thCls}>Date</th>
                  </tr>
                </thead>
                <tbody>
                  {data.po_history.prior_supplier_grns.map((p) => (
                    <tr key={p.id} className={`border-t border-line ${trCls}`}>
                      <td className={tdCls}><Link href={`/retail/stock/grn-detail?id=${p.id}`} className="font-medium text-emerald-300 hover:underline">{p.grn_no}</Link></td>
                      <td className={tdCls}>{p.status}</td>
                      <td className={tdNumCls}>{formatPaisa(p.total_cost_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(p.grand_total_paisa)}</td>
                      <td className={tdCls}>{fmtDate(p.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="mt-2 text-sm text-muted">No earlier GRNs from this supplier.</p>
          )}
        </Card>
      )}

      <Card title="Related Operations">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {RELATED_OPS.map((op) => (
            <Link key={op.label} href={op.href} className="rounded-xl border border-line bg-inset/40 px-4 py-3 transition brand-hover-border">
              <span className="block font-medium text-ink">{op.label}</span>
              <span className="block text-xs text-muted">{op.note}</span>
            </Link>
          ))}
        </div>
      </Card>

      {/* Print preview — the sheet that window.print() prints. */}
      <Card title={`Print Preview — ${template === "standard" ? "Standard" : "Custom Templates"}`}>
        <div className="retail-grn-print">
          <h2 style={{ fontSize: 20, fontWeight: 800, margin: 0, textAlign: "center" }}>{shopName}</h2>
          <p style={{ margin: "6px 0 0", textAlign: "center", fontSize: 15, fontWeight: 800, letterSpacing: 1.5, borderTop: "2px solid #111", borderBottom: "2px solid #111", padding: "5px 0" }}>
            GOODS RECEIVED NOTE
          </p>
          <p style={{ margin: "8px 0 0", textAlign: "center", fontSize: 12 }}>
            GRN No.: {grn.grn_no} · Supplier: {grn.supplier_name} · Date: {fmtDate(grn.created_at)} · Status: {grn.status}
            {grn.invoice_no ? ` · Invoice: ${grn.invoice_no}` : ""}
            {grn.due_date ? ` · Due: ${fmtDate(grn.due_date)}` : ""}
            {grn.payment_mode ? ` · Payment: ${grn.payment_mode}` : ""}
          </p>
          <table>
            <thead>
              <tr>
                <th>Product</th>
                <th>Batch</th>
                <th className="num">Unit Qty</th>
                <th className="num">Cost</th>
                {template === "standard" && <th className="num">Discount</th>}
                {template === "standard" && <th className="num">Purchase Tax</th>}
                {showRetailPrice && <th className="num">R Price</th>}
                <th className="num">Total Amt</th>
              </tr>
            </thead>
            <tbody>
              {lineRows.map((r) => (
                <tr key={r.item.id}>
                  <td>{r.info?.name ?? r.item.product_name ?? r.item.product_id ?? "Deleted product"}{r.item.comment ? ` — ${r.item.comment}` : ""}</td>
                  <td>{r.item.batch_no?.trim() || "—"}</td>
                  <td className="num">{r.item.qty}</td>
                  <td className="num">{formatPaisa(r.item.cost_paisa)}</td>
                  {template === "standard" && <td className="num">{r.item.discount_paisa > 0 ? formatPaisa(r.item.discount_paisa) : "—"}</td>}
                  {template === "standard" && <td className="num">{r.item.purchase_tax_paisa > 0 ? formatPaisa(r.item.purchase_tax_paisa) : "—"}</td>}
                  {showRetailPrice && <td className="num">{netRetailPaisa(r.info) === null ? "—" : formatPaisa(netRetailPaisa(r.info) as number)}</td>}
                  <td className="num">{formatPaisa(r.gross - r.item.discount_paisa)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ marginTop: 12, fontSize: 13, textAlign: "right", borderTop: "3px double #111", paddingTop: 6 }}>
            <p style={{ margin: "2px 0" }}>Goods total: {formatPaisa(grn.total_cost_paisa)}</p>
            {grn.discount_total_paisa > 0 && <p style={{ margin: "2px 0" }}>Discount: − {formatPaisa(grn.discount_total_paisa)}</p>}
            {landedTotal > 0 && <p style={{ margin: "2px 0" }}>Landed cost: + {formatPaisa(landedTotal)}</p>}
            {grn.purchase_tax_total_paisa > 0 && <p style={{ margin: "2px 0" }}>Purchase tax: + {formatPaisa(grn.purchase_tax_total_paisa)}</p>}
            {grn.advance_tax_paisa > 0 && <p style={{ margin: "2px 0" }}>Advance tax: + {formatPaisa(grn.advance_tax_paisa)}</p>}
            {grn.adj_amount_paisa !== 0 && <p style={{ margin: "2px 0" }}>Adjustment: {grn.adj_amount_paisa > 0 ? "+ " : "− "}{formatPaisa(Math.abs(grn.adj_amount_paisa))}</p>}
            <p style={{ margin: "6px 0 0", fontWeight: 800, fontSize: 16 }}>Grand total: {formatPaisa(grn.grand_total_paisa)}</p>
            {grn.invoice_amount_paisa !== null && <p style={{ margin: "2px 0" }}>Invoice amount: {formatPaisa(grn.invoice_amount_paisa)}</p>}
          </div>
          {grn.comments && <p style={{ marginTop: 10, fontSize: 12 }}>Comments: {grn.comments}</p>}
          <p style={{ marginTop: 14, fontSize: 12, textAlign: "center" }}>Thank you.</p>
          <p style={{ marginTop: 4, fontSize: 10, letterSpacing: 1.5, color: "#555", textAlign: "center" }}>
            {demoPoweredBy("Powered by asanaipos.com")}
          </p>
          <p style={{ marginTop: 14, fontSize: 11, color: "#555" }}>
            {shopName} · Goods Receipt Note {grn.grn_no} · Printed {new Date().toLocaleDateString("en-PK")}
          </p>
        </div>
      </Card>

      </div>

      {editOpen && grn.status === "draft" && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4 am-overlay" role="dialog" aria-modal="true" aria-label="Edit GRN details">
          <div
            className="w-full max-w-2xl rounded-2xl border border-line bg-panel p-5"
            onKeyDown={(e) => handleEnterToNextField(e, () => void saveEdit())}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-lg font-semibold text-ink">Edit GRN Details — {grn.grn_no}</h2>
              <DialogCloseButton
                onClose={() => {
                  if (!busy) setEditOpen(false);
                }}
                label="Close edit GRN details"
              />
            </div>
            <p className="mt-1 text-sm text-muted">Drafts only — a received GRN cannot be changed. Changing a quantity or a landed-cost expense recomputes every line and the grand total exactly.</p>
            <ErrorBox error={editError} onDismiss={() => setEditError(null)} />
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <Field label="Invoice no.">
                <input className={inputCls} value={eInvoiceNo} onChange={(e) => setEInvoiceNo(e.target.value)} maxLength={60} />
              </Field>
              <Field label="Invoice amount (Rs)">
                <input className={inputCls} type="number" min="0" step="0.01" value={eInvoiceAmountRs} onChange={(e) => setEInvoiceAmountRs(e.target.value)} />
              </Field>
              <Field label="Bill no.">
                <input className={inputCls} value={eBillNo} onChange={(e) => setEBillNo(e.target.value)} maxLength={60} />
              </Field>
              <Field label="Bill date">
                <input className={inputCls} type="date" value={eBillDate} onChange={(e) => setEBillDate(e.target.value)} />
              </Field>
              <Field label="Due date">
                <input className={inputCls} type="date" value={eDueDate} onChange={(e) => setEDueDate(e.target.value)} />
              </Field>
              <Field label="Payment mode">
                <select className={selectCls} value={ePaymentMode} onChange={(e) => setEPaymentMode(e.target.value)}>
                  <option value="">— Not recorded —</option>
                  <option value="cash">Cash</option>
                  <option value="credit">Credit</option>
                </select>
              </Field>
              <div className="sm:col-span-2">
                <Field label="Comments">
                  <input className={inputCls} value={eComments} onChange={(e) => setEComments(e.target.value)} maxLength={1000} />
                </Field>
              </div>
              <Field label="Loading expense (Rs)">
                <input className={inputCls} type="number" min="0" step="0.01" value={eLoadingRs} onChange={(e) => setELoadingRs(e.target.value)} />
              </Field>
              <Field label="Freight expense (Rs)">
                <input className={inputCls} type="number" min="0" step="0.01" value={eFreightRs} onChange={(e) => setEFreightRs(e.target.value)} />
              </Field>
              <Field label="Other expense (Rs)">
                <input className={inputCls} type="number" min="0" step="0.01" value={eOtherRs} onChange={(e) => setEOtherRs(e.target.value)} />
              </Field>
              <Field label="Advance tax %">
                <input className={inputCls} type="number" min="0" max="100" step="0.01" value={eAdvPct} onChange={(e) => setEAdvPct(e.target.value)} />
              </Field>
              <Field label="Advance tax (Rs)">
                <input className={inputCls} type="number" min="0" step="0.01" value={eAdvRs} onChange={(e) => setEAdvRs(e.target.value)} />
              </Field>
              <Field label="Adjustment amount (Rs)">
                <input className={inputCls} type="text" inputMode="decimal" value={eAdjRs} onChange={(e) => setEAdjRs(e.target.value)} />
              </Field>
            </div>
            <div className="mt-4 space-y-3">
              <p className="text-sm font-medium text-ink2">Lines — quantity and comment</p>
              {grn.items.map((item) => (
                <div key={item.id} className="grid gap-3 sm:grid-cols-[10rem_1fr]">
                  <Field label="Quantity">
                    <input
                      className={inputCls}
                      type="number"
                      min="0.001"
                      step="0.001"
                      value={eQtyByLine[item.id] ?? ""}
                      onChange={(e) => setEQtyByLine((cur) => ({ ...cur, [item.id]: e.target.value }))}
                      aria-label={`Quantity for ${(item.product_id ? data.line_info[item.product_id]?.name : undefined) ?? item.product_name ?? "line"}`}
                    />
                  </Field>
                  <Field label={(item.product_id ? data.line_info[item.product_id]?.name : undefined) ?? item.product_name ?? item.product_id ?? "Deleted product"}>
                    <input
                      className={inputCls}
                      value={eCommentsByLine[item.id] ?? ""}
                      onChange={(e) => setECommentsByLine((cur) => ({ ...cur, [item.id]: e.target.value }))}
                      maxLength={200}
                      placeholder="Line comment"
                    />
                  </Field>
                </div>
              ))}
            </div>
            <div className="mt-5 flex flex-wrap gap-2">
              <button type="button" className={btnCls} onClick={() => void saveEdit()} disabled={busy}>
                {busy ? "Saving…" : "Save Changes"}
              </button>
              <button type="button" className={btnGhostCls} onClick={() => setEditOpen(false)} disabled={busy}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {/* (211) Return items to the supplier from this posted GRN. */}
      {returnOpen && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4 am-overlay" role="dialog" aria-modal="true" aria-label="Return items to supplier">
          <div className="w-full max-w-2xl rounded-2xl border border-line bg-panel p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-lg font-semibold text-ink">Return items to supplier — {grn.grn_no}</h2>
              <DialogCloseButton
                onClose={() => {
                  if (!returnBusy) setReturnOpen(false);
                }}
                label="Close return items"
              />
            </div>
            <p className="mt-1 text-sm text-muted">
              Supplier: {grn.supplier_name} · Only what this GRN still has returnable can go back — never more than received, and stock already sold cannot be returned. Sending deducts the stock and reduces what is owed to the supplier.
            </p>
            <ErrorBox error={returnError} onDismiss={() => setReturnError(null)} />
            {!returnable ? (
              <p className="mt-4 text-sm text-muted">Loading returnable quantities…</p>
            ) : createdReturn ? (
              <div className="mt-4 space-y-3">
                <p className="text-sm">
                  <span className="text-muted">Return:</span>{" "}
                  <strong className="text-ink">{createdReturn.return_no}</strong>{" "}
                  <Pill tone={createdReturn.status === "sent" ? "green" : "amber"}>{createdReturn.status === "sent" ? "Sent" : "Draft"}</Pill>
                </p>
                <p className="text-sm"><span className="text-muted">Claim against supplier:</span> <strong className="text-ink">{formatPaisa(createdReturn.total_claim_paisa)}</strong></p>
                <p className="text-sm"><span className="text-muted">Reason:</span> <strong className="text-ink">{returnReason}</strong></p>
                {createdReturn.status === "draft" ? (
                  <p className="text-sm text-muted">Draft saved — stock is NOT deducted yet. Send it to deduct the stock and record the supplier claim.</p>
                ) : (
                  <p className="text-sm text-muted">Sent — stock deducted and the supplier claim recorded. The return slip is in Stock → Purchase Returns.</p>
                )}
                <div className="flex flex-wrap gap-2">
                  {createdReturn.status === "draft" && (
                    <button type="button" className={btnCls} onClick={() => void sendReturn()} disabled={returnBusy}>
                      {returnBusy ? "Sending…" : "Send to supplier"}
                    </button>
                  )}
                  <Link href="/retail/stock?tab=returns" className={btnGhostCls}>Open Stock → Purchase Returns</Link>
                  <button type="button" className={btnGhostCls} onClick={() => setReturnOpen(false)} disabled={returnBusy}>Close</button>
                </div>
              </div>
            ) : (
              <>
                <div className={`mt-4 ${tableWrapCls}`}>
                  <table className="w-full text-sm">
                    <thead className={theadCls}>
                      <tr>
                        <th className={thCls}>Product</th>
                        <th className={thNumCls}>Received</th>
                        <th className={thNumCls}>Returned</th>
                        <th className={thNumCls}>Returnable</th>
                        <th className={thNumCls}>Return qty</th>
                      </tr>
                    </thead>
                    <tbody>
                      {returnable.items.map((line) => (
                        <tr key={line.id} className={`border-t border-line ${trCls}`}>
                          <td className={tdCls}>
                            <span className="font-medium text-ink">{line.product_name}</span>
                            <span className="block text-xs text-muted">{line.product_sku}{line.batch_no ? ` · Batch ${line.batch_no}` : ""} · {formatPaisa(line.cost_paisa)} each</span>
                            {line.draft_qty > 0 && <span className="block text-xs text-amber-200">{line.draft_qty} in a draft return (not sent yet)</span>}
                          </td>
                          <td className={tdNumCls}>{line.qty} {line.base_unit}</td>
                          <td className={tdNumCls}>{line.returned_qty}</td>
                          <td className={tdNumCls}>{line.remaining_qty}</td>
                          <td className={tdNumCls}>
                            <input
                              className={inputCls}
                              type="number"
                              step="any"
                              min={0}
                              max={line.remaining_qty}
                              value={returnQtys[line.id] ?? ""}
                              disabled={line.remaining_qty <= 0}
                              placeholder="0"
                              aria-label={`Return quantity for ${line.product_name}`}
                              onChange={(e) => setReturnQtys((cur) => ({ ...cur, [line.id]: e.target.value }))}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="mt-4">
                  <Field label="Reason (required)">
                    <input
                      className={inputCls}
                      value={returnReason}
                      onChange={(e) => setReturnReason(e.target.value)}
                      maxLength={200}
                      placeholder="e.g. Damaged goods, expired stock, wrong item delivered"
                    />
                  </Field>
                </div>
                <div className="mt-5 flex flex-wrap gap-2">
                  <button type="button" className={btnCls} onClick={() => void createReturn()} disabled={returnBusy}>
                    {returnBusy ? "Creating…" : "Create draft return"}
                  </button>
                  <button type="button" className={btnGhostCls} onClick={() => setReturnOpen(false)} disabled={returnBusy}>Cancel</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
