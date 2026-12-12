"use client";

// Retail GRN receiving wizard (038) — five steps:
//   1 Supplier → 2 Items → 3 Quantities & Rates → 4 Preview → 5 Confirm
// Nothing is saved during steps 1–4. On the Confirm step, one click
// creates the draft GRN and records it as received
// (POST /api/retail/grns, then POST /api/retail/grns/[id]/receive).
// (180) Receiving records the delivery only — the stock is NOT
// added here. It is added when the received GRN is posted from
// Goods Receipts Posting (POST /api/retail/grns/[id]/post).

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { apiGet, apiPost } from "@/lib/client";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import {
  ProductPager,
  usePagedProducts,
} from "../../components/usePagedProducts";
import { GRN_WIZARD_BOTTOM_CLEARANCE_CLASS } from "@/lib/retail-grn-wizard-layout";
import { formatPaisa, paisaToRupeesInput, rupeesToPaisa } from "@/lib/money";
import {
  defaultDiscountValueFromPayload,
  netUnitPriceAfterDefaultDiscount,
} from "@/lib/retail-schemes";
import {
  formatConversions,
  formatPacks,
  grnGrandTotalPaisa,
  grnLineDiscountPaisa,
  grnLinePurchaseTaxPaisa,
  grnLineTotalPaisa,
} from "@/lib/retail-stock";
import {
  Card,
  DialogCloseButton,
  EmptyNote,
  ErrorBox,
  Field,
  PageHeader,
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
} from "../../../components/ui";

interface ProductRow {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  base_unit: string;
  cost_paisa: number;
  retail_price_paisa: number;
  is_active: boolean;
  not_for_discount?: boolean;
  /** (owner Dec 6) The standing Default Discount (the products
   *  payload resolves it) — the retail reference price on this
   *  screen shows net of it. Cost figures never net. */
  default_discount?:
    | { type: "flat_off"; amount_paisa: number }
    | { type: "percent_off"; percent: number }
    | null;
  /** (172, Candela C4) Purchase-tax %/basis — the default purchase-tax
   *  % offered on each GRN line (editable per line). */
  purchase_tax_percent: number | null;
  purchase_tax_basis: "retail" | "purchase" | null;
  /** (DOE #25/#40) Sellable packs above the base unit — the
   *  products API returns units with every product. */
  units?: { unit_name: string; factor_to_base: number }[];
  average_cost_paisa?: number | null;
}
/** (owner Dec 6) The retail reference price this screen shows:
 *  net of the item's Default Discount (what the customer pays).
 *  Cost figures never net. */
function netRetailPaisa(p: {
  retail_price_paisa: number;
  not_for_discount?: boolean;
  default_discount?:
    | { type: "flat_off"; amount_paisa: number }
    | { type: "percent_off"; percent: number }
    | null;
}): number {
  return p.not_for_discount === true
    ? p.retail_price_paisa
    : netUnitPriceAfterDefaultDiscount(
        p.retail_price_paisa,
        defaultDiscountValueFromPayload(p.default_discount),
      );
}

interface SupplierRow { id: string; name: string }
interface BranchRowLite { id: string; name: string }
interface PurchaseOrderRow { id: string; po_no: string; supplier_name: string; status: string }

interface Line {
  product: ProductRow;
  qty: number;
  costRupees: string;
  batchNo: string;
  expiryDate: string;
  /** Manufacturing date (owner Dec 12, 2026 — stickers must show
   *  MFG): defaults to the GRN date (today), editable per line. */
  mfgDate: string;
  /** (172, Candela C4) In-GRN discount % on this line. */
  discountPercent: string;
  /** (172, Candela C4) Purchase-tax % on this line (defaults to the
   *  product's C2 purchase-tax %). */
  purchaseTaxPercent: string;
  /** (172, Candela C4) Per-line comment (shown on the GRN detail). */
  comment: string;
}

const STEPS = ["Supplier", "Items", "Quantities & Rates", "Preview", "Confirm"] as const;

export default function ReceiveApp() {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [supplierName, setSupplierName] = useState("");
  const [supplierId, setSupplierId] = useState<string | null>(null);
  const [suppliers, setSuppliers] = useState<SupplierRow[]>([]);
  const [branchId, setBranchId] = useState("");
  const [branches, setBranches] = useState<BranchRowLite[]>([]);

  // (speed round 3) Server page (100 rows) + server search for
  // the Items step — the whole catalog no longer downloads when
  // the wizard reaches step 2. Added lines keep their product
  // row, so paging/searching never loses a line.
  const [error, setError] = useState<string | null>(null);
  const paged = usePagedProducts<ProductRow>(undefined, setError);
  const products = paged.loaded ? paged.rows : null;
  const search = paged.search;
  const setSearch = paged.setSearch;
  const [lines, setLines] = useState<Line[]>([]);

  // (172, Candela C4) GRN header depth — invoice/bill/due/payment/
  // comments + the purchase order this delivery belongs to.
  const [invoiceNo, setInvoiceNo] = useState("");
  const [invoiceAmountRs, setInvoiceAmountRs] = useState("");
  const [billNo, setBillNo] = useState("");
  const [billDate, setBillDate] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [paymentMode, setPaymentMode] = useState("");
  const [grnComments, setGrnComments] = useState("");
  const [poId, setPoId] = useState("");
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrderRow[]>([]);
  // Landed-cost expenses + advance tax + adjustment — edited on the
  // Preview step, where the totals breakdown shows them live.
  const [loadingRs, setLoadingRs] = useState("");
  const [freightRs, setFreightRs] = useState("");
  const [otherRs, setOtherRs] = useState("");
  const [advanceTaxPercent, setAdvanceTaxPercent] = useState("");
  const [advanceTaxRs, setAdvanceTaxRs] = useState("");
  const [adjAmountRs, setAdjAmountRs] = useState("");

  // (DOE #21) Per-line product detail — on-hand, average cost,
  // pack sizes and the last posted cost — for the "Show detail"
  // expander on the Quantities step. Fetched once for all lines
  // when the first expander opens, then cached for the wizard.
  interface ProductDetail {
    product_id: string;
    name: string;
    sku: string;
    base_unit: string;
    retail_price_paisa: number | null;
    /** (owner Dec 6) The standing Default Discount — the Retail
     *  reference figure shows net of it. */
    default_discount?:
      | { type: "flat_off"; amount_paisa: number }
      | { type: "percent_off"; percent: number }
      | null;
    on_hand_qty: number;
    avg_cost_paisa: number | null;
    packs: { unit_name: string; factor_to_base: number }[];
  }
  interface ProductInfoResponse {
    line_info: Record<string, ProductDetail>;
    last_costs: { product_id: string; cost_paisa: number; grn_no: string; received_at: string | null }[];
  }
  const [productInfo, setProductInfo] = useState<ProductInfoResponse | null>(null);
  const [detailOpen, setDetailOpen] = useState<Record<string, boolean>>({});
  const [detailLoading, setDetailLoading] = useState(false);

  async function ensureProductInfo(productId: string) {
    // A line added after the first fetch is not in the cache yet —
    // refetch the whole set when the opened product is missing.
    if (productInfo !== null && productInfo.line_info[productId]) return;
    if (detailLoading || lines.length === 0) return;
    setDetailLoading(true);
    try {
      const ids = lines.map((l) => l.product.id).join(",");
      const res = await apiGet<ProductInfoResponse>(
        `/api/retail/grns/product-info?ids=${encodeURIComponent(ids)}`,
      );
      setProductInfo(res);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDetailLoading(false);
    }
  }

  function toggleDetail(productId: string) {
    setDetailOpen((cur) => ({ ...cur, [productId]: !cur[productId] }));
    void ensureProductInfo(productId);
  }

  // (DOE #25) How many whole packs the line quantity is — "24 pcs
  // = 2 Cartons" — shown beside the conversion sentence. Only
  // whole packs are shown; a part pack stays in base units.
  function packQtyText(l: Line): string {
    const parts: string[] = [];
    for (const u of l.product.units ?? []) {
      const factor = Number(u.factor_to_base);
      if (!(factor > 1) || !(l.qty > 0)) continue;
      const n = l.qty / factor;
      if (Number.isInteger(n)) parts.push(`${n} ${u.unit_name}`);
    }
    return parts.join(" · ");
  }

  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ id: string; grn_no: string; total_cost_paisa: number; grand_total_paisa: number; items: number } | null>(null);
  const [held, setHeld] = useState<{ grn_no: string; grand_total_paisa: number; items: number } | null>(null);
  const [draftWarning, setDraftWarning] = useState<string | null>(null);

  // Optional vendor scheme / benefit (061, Wave 2 b4): recorded
  // against the created GRN after receiving. Tracking only — free
  // quantities enter stock as ordinary lines above (at zero cost).
  const [benefitType, setBenefitType] = useState("");
  const [benefitDescription, setBenefitDescription] = useState("");
  const [benefitAmountRs, setBenefitAmountRs] = useState("");
  const [benefitQty, setBenefitQty] = useState("");
  const [benefitNote, setBenefitNote] = useState<string | null>(null);

  // Optional lookups: existing suppliers (inventory module) and branches.
  // Both are best-effort — free-text supplier entry always works.
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const s = await apiGet<{ suppliers: SupplierRow[] }>("/api/inventory/suppliers");
        if (live) setSuppliers(s.suppliers ?? []);
      } catch { /* free-text supplier entry remains available */ }
      try {
        const b = await apiGet<{ branches: BranchRowLite[] }>("/api/branches");
        if (live) setBranches(b.branches ?? []);
      } catch { /* branch stays unset (nullable on the GRN) */ }
      // (172, Candela C4) Open purchase orders, so a delivery can be
      // linked to its PO. Best-effort — a GRN without a PO is fine.
      try {
        const lists = await Promise.all(
          ["approved", "ordered", "partially_received"].map((status) =>
            apiGet<{ purchase_orders: PurchaseOrderRow[] }>(`/api/retail/purchase-orders?status=${status}`),
          ),
        );
        if (live) {
          setPurchaseOrders(lists.flatMap((r) => r.purchase_orders ?? []));
        }
      } catch { /* PO link stays unset */ }
    })();
    return () => { live = false; };
  }, []);



  const visibleProducts = products ?? [];

  function addProduct(p: ProductRow) {
    setLines((cur) => {
      if (cur.some((l) => l.product.id === p.id)) return cur;
      // Expiry is OPTIONAL (owner Dec 7, 2026) — a new line starts
      // with no expiry date; the cashier may add one, and a given
      // date must be today or later. Expiry stays per-batch — the
      // product form has no single expiry date. MFG (owner Dec 12,
      // 2026) starts at the GRN date (today) — the pack date is
      // editable, and the server defaults a blank MFG the same way.
      return [...cur, {
        product: p,
        qty: 1,
        costRupees: paisaToRupeesInput(p.cost_paisa),
        batchNo: "",
        expiryDate: "",
        mfgDate: new Date().toISOString().slice(0, 10),
        // (172, Candela C4) Discount starts at 0; purchase tax starts
        // at the product's C2 purchase-tax % (0 when the product has
        // none) — both editable per line on the Quantities step.
        discountPercent: "0",
        purchaseTaxPercent: String(p.purchase_tax_percent ?? 0),
        comment: "",
      }];
    });
  }

  function updateLine(id: string, patch: Partial<Line>) {
    setLines((cur) => cur.map((l) => (l.product.id === id ? { ...l, ...patch } : l)));
  }

  // (172, Candela C4) Client-side GRN math — the same pure helpers
  // the server uses, so the preview the user sees is the GRN the
  // server stores. Landed cost is allocated pro-rata by line gross.
  const lineCostPaisa = (l: Line) => rupeesToPaisa(l.costRupees) ?? 0;
  const lineGross = (l: Line) => grnLineTotalPaisa({ qty: l.qty, cost_paisa: lineCostPaisa(l) });
  const lineDiscount = (l: Line) =>
    grnLineDiscountPaisa(lineGross(l), Number(l.discountPercent) || 0);
  const linePurchaseTax = (l: Line) =>
    grnLinePurchaseTaxPaisa({
      qty: l.qty,
      cost_paisa: lineCostPaisa(l),
      retail_price_paisa: l.product.retail_price_paisa,
      purchase_tax_percent: Number(l.purchaseTaxPercent) || 0,
      purchase_tax_basis: l.product.purchase_tax_basis,
    });
  const lineNetTotal = (l: Line) => lineGross(l) - lineDiscount(l);
  const goodsTotal = lines.reduce((sum, l) => sum + lineGross(l), 0);
  const discountTotal = lines.reduce((sum, l) => sum + lineDiscount(l), 0);
  const purchaseTaxTotal = lines.reduce((sum, l) => sum + linePurchaseTax(l), 0);
  const landedTotal =
    (rupeesToPaisa(loadingRs) ?? 0) + (rupeesToPaisa(freightRs) ?? 0) + (rupeesToPaisa(otherRs) ?? 0);
  // Advance tax: the Rs value is the authority when typed; when only
  // a % is typed it is computed on the net goods value.
  const advanceTaxPaisa =
    advanceTaxRs.trim() !== ""
      ? (rupeesToPaisa(advanceTaxRs) ?? 0)
      : advanceTaxPercent.trim() !== ""
        ? Math.round(((goodsTotal - discountTotal) * (Number(advanceTaxPercent) || 0)) / 100)
        : 0;
  const adjPaisa = parseSignedRupees(adjAmountRs);
  const grandTotal = grnGrandTotalPaisa({
    goods_paisa: goodsTotal,
    discount_paisa: discountTotal,
    landed_paisa: landedTotal,
    purchase_tax_paisa: purchaseTaxTotal,
    advance_tax_paisa: advanceTaxPaisa,
    adj_paisa: adjPaisa ?? 0,
  });
  const invoiceAmountPaisa = invoiceAmountRs.trim() === "" ? null : (rupeesToPaisa(invoiceAmountRs) ?? null);

  function parseSignedRupees(value: string): number | null {
    const s = value.trim();
    if (s === "") return null;
    const m = /^(-?)(\d+)(\.\d{1,2})?$/.exec(s);
    if (!m) return null;
    const sign = m[1] === "-" ? -1 : 1;
    const frac = (m[3] ?? ".").slice(1).padEnd(2, "0");
    return sign * (parseInt(m[2], 10) * 100 + parseInt(frac, 10));
  }

  const lineTotal = (l: Line) => lineNetTotal(l);

  function validateStep(): string | null {
    if (step === 0 && !supplierName.trim()) return "Supplier is required";
    if (step === 1 && lines.length === 0) return "Add at least one product";
    if (step === 2) {
      const today = new Date().toISOString().slice(0, 10);
      for (const l of lines) {
        if (!(l.qty > 0)) return `Quantity for ${l.product.name} must be above 0`;
        if (rupeesToPaisa(l.costRupees) === null) return `Cost for ${l.product.name} must be a valid amount`;
        // Expiry is optional (owner Dec 7, 2026) — only a given
        // date is checked, and it must be today or later.
        if (l.expiryDate && l.expiryDate < today) return `Expiry Date for ${l.product.name} must be today or later — expired stock cannot be received`;
        // MFG (owner Dec 12, 2026) — a given date must be today or
        // earlier, and on or before the expiry when both are given.
        if (l.mfgDate && l.mfgDate > today) return `MFG Date for ${l.product.name} must be today or earlier — a future manufacturing date cannot be received`;
        if (l.mfgDate && l.expiryDate && l.mfgDate > l.expiryDate) return `MFG Date for ${l.product.name} must be on or before the Expiry Date`;
        const disc = Number(l.discountPercent);
        if (l.discountPercent.trim() !== "" && (!Number.isFinite(disc) || disc < 0 || disc > 100)) {
          return `Discount for ${l.product.name} must be a percentage between 0 and 100`;
        }
        const tax = Number(l.purchaseTaxPercent);
        if (l.purchaseTaxPercent.trim() !== "" && (!Number.isFinite(tax) || tax < 0 || tax > 100)) {
          return `Purchase Tax for ${l.product.name} must be a percentage between 0 and 100`;
        }
      }
    }
    if (step === 3) {
      if (invoiceAmountRs.trim() !== "" && rupeesToPaisa(invoiceAmountRs) === null) {
        return "Invoice Amount must be a valid amount";
      }
      for (const [label, value] of [["Loading Expense", loadingRs], ["Freight Expense", freightRs], ["Other Expense", otherRs]] as const) {
        if (value.trim() !== "" && rupeesToPaisa(value) === null) return `${label} must be a valid amount`;
      }
      const advPct = Number(advanceTaxPercent);
      if (advanceTaxPercent.trim() !== "" && (!Number.isFinite(advPct) || advPct < 0 || advPct > 100)) {
        return "Advance Tax % must be a percentage between 0 and 100";
      }
      if (advanceTaxRs.trim() !== "" && rupeesToPaisa(advanceTaxRs) === null) {
        return "Val must be a valid amount";
      }
      if (adjAmountRs.trim() !== "" && parseSignedRupees(adjAmountRs) === null) {
        return "Adj. Amount must be a valid amount (a negative value is allowed)";
      }
    }
    return null;
  }

  function next() {
    const problem = validateStep();
    if (problem) { setError(problem); return; }
    setError(null);
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  }
  function back() {
    setError(null);
    setStep((s) => Math.max(s - 1, 0));
  }

  // (172, Candela C4) The full GRN payload, including the header
  // depth and per-line discount / purchase tax / comments. The
  // server derives the discount, tax, landed and grand totals.
  function grnPayload() {
    return {
      supplierName: supplierName.trim(),
      supplierId,
      branchId: branchId || null,
      poId: poId || null,
      invoiceNo: invoiceNo.trim() || null,
      invoiceAmountPaisa: invoiceAmountPaisa,
      billNo: billNo.trim() || null,
      billDate: billDate || null,
      dueDate: dueDate || null,
      paymentMode: paymentMode || null,
      comments: grnComments.trim() || null,
      loadingExpensePaisa: rupeesToPaisa(loadingRs) ?? 0,
      freightExpensePaisa: rupeesToPaisa(freightRs) ?? 0,
      otherExpensePaisa: rupeesToPaisa(otherRs) ?? 0,
      advanceTaxPercent: advanceTaxPercent.trim() === "" ? null : Number(advanceTaxPercent),
      advanceTaxPaisa: advanceTaxPaisa,
      adjAmountPaisa: adjPaisa ?? 0,
      items: lines.map((l) => ({
        productId: l.product.id,
        qty: l.qty,
        costPaisa: rupeesToPaisa(l.costRupees) ?? 0,
        batchNo: l.batchNo.trim() || null,
        expiryDate: l.expiryDate || null,
        mfgDate: l.mfgDate || null,
        discountPercent: l.discountPercent.trim() === "" ? null : Number(l.discountPercent),
        purchaseTaxPercent: l.purchaseTaxPercent.trim() === "" ? null : Number(l.purchaseTaxPercent),
        comment: l.comment.trim() || null,
      })),
    };
  }

  async function confirmAndReceive() {
    setBusy(true);
    setError(null);
    setDraftWarning(null);
    try {
      const created = await apiPost<{ grn: { id: string; grn_no: string; total_cost_paisa: number; grand_total_paisa: number; items: unknown[] } }>(
        "/api/retail/grns",
        grnPayload(),
      );
      try {
        const received = await apiPost<{ grn: { grn_no: string; total_cost_paisa: number; grand_total_paisa: number; items: unknown[] } }>(
          `/api/retail/grns/${created.grn.id}/receive`,
          {},
        );
        setDone({
          id: created.grn.id,
          grn_no: received.grn.grn_no,
          total_cost_paisa: received.grn.total_cost_paisa,
          grand_total_paisa: received.grn.grand_total_paisa,
          items: received.grn.items.length,
        });
        if (benefitType) {
          try {
            await apiPost("/api/retail/grns/vendor-benefits", {
              grnId: created.grn.id,
              benefitType,
              description: benefitDescription.trim(),
              amountPaisa: benefitAmountRs.trim() === "" ? 0 : (rupeesToPaisa(benefitAmountRs) ?? 0),
              qty: benefitQty.trim() === "" ? undefined : Number(benefitQty),
            });
            setBenefitNote("Vendor benefit recorded for this GRN — see Vendor Schemes & Benefits on the Stock screen.");
          } catch {
            setBenefitNote("The GRN was received, but the vendor benefit could not be recorded. Record it from Vendor Schemes & Benefits on the Stock screen.");
          }
        }
      } catch (e) {
        // The draft exists but stock was NOT received — say so plainly.
        setDraftWarning(
          `Draft ${created.grn.grn_no} was created but receiving failed: ${(e as Error).message}. ` +
          "The stock has not been added. Receive the draft again from the Stock screen once the problem is fixed.",
        );
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // (172, Candela C4) Hold: save the draft WITHOUT receiving it.
  // The stock is not added; the draft sits in the Held GRNs list on
  // the Stock screen, where it can be received later (Retrieve).
  async function saveDraft() {
    setBusy(true);
    setError(null);
    setDraftWarning(null);
    try {
      const created = await apiPost<{ grn: { id: string; grn_no: string; grand_total_paisa: number; items: unknown[] } }>(
        "/api/retail/grns",
        grnPayload(),
      );
      setHeld({
        grn_no: created.grn.grn_no,
        grand_total_paisa: created.grn.grand_total_paisa,
        items: created.grn.items.length,
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function resetWizard() {
    setDone(null);
    setHeld(null);
    setLines([]);
    setProductInfo(null);
    setDetailOpen({});
    setSupplierName("");
    setSupplierId(null);
    setInvoiceNo("");
    setInvoiceAmountRs("");
    setBillNo("");
    setBillDate("");
    setDueDate("");
    setPaymentMode("");
    setGrnComments("");
    setPoId("");
    setLoadingRs("");
    setFreightRs("");
    setOtherRs("");
    setAdvanceTaxPercent("");
    setAdvanceTaxRs("");
    setAdjAmountRs("");
    setStep(0);
  }

  if (held) {
    return (
      <div className="retail-neat retail-fit space-y-4">
        <PageHeader title="GRN Hold" subtitle="The draft is saved and the stock has NOT been added yet." back={{ href: "/retail/stock", label: "Stock", iconOnly: true }} />
        {/* (Train C + screens-audit) Bottom clearance — see lib/retail-grn-wizard-layout.ts: the fixed Asan FAB dock (92px) covered this page's bottom row at 1366x768; pb-32 on the scroll region lets the bottom row scroll 36px clear — same geometry inside the fixed-height root. */}
        <div className={`retail-scroll space-y-4 ${GRN_WIZARD_BOTTOM_CLEARANCE_CLASS}`}>
        <Card title="Draft Saved — Held">
          <div className="space-y-2 text-sm">
            <p><span className="text-muted">GRN number:</span> <strong className="text-ink">{held.grn_no}</strong></p>
            <p><span className="text-muted">Items:</span> <strong className="text-ink">{held.items}</strong></p>
            <p><span className="text-muted">Total Amount:</span> <strong className="text-ink">{formatPaisa(held.grand_total_paisa)}</strong></p>
            <p><span className="text-muted">Supplier:</span> <strong className="text-ink">{supplierName}</strong></p>
            <p className="text-muted">Receive it from the Held GRNs list on the Stock screen when the delivery is checked.</p>
          </div>
          <div className="mt-5 flex flex-wrap gap-2">
            <Link href="/retail/stock" className={btnCls}>Back to Stock</Link>
            <button type="button" className={btnGhostCls} onClick={resetWizard}>
              Receive Another Delivery
            </button>
          </div>
        </Card>
        </div>
      </div>
    );
  }

  if (done) {
    return (
      <div className="retail-neat retail-fit space-y-4">
        <PageHeader title="GRN Received" subtitle="The Goods Receipt Note is recorded as received. The stock will be added when it is posted from Goods Receipts Posting." back={{ href: "/retail/stock", label: "Stock", iconOnly: true }} />
        {/* (Train C + screens-audit) Bottom clearance — see lib/retail-grn-wizard-layout.ts: the fixed Asan FAB dock (92px) covered this page's bottom row at 1366x768; pb-32 on the scroll region lets the bottom row scroll 36px clear — same geometry inside the fixed-height root. */}
        <div className={`retail-scroll space-y-4 ${GRN_WIZARD_BOTTOM_CLEARANCE_CLASS}`}>
        <Card title="Receiving Complete">
          <div className="space-y-2 text-sm">
            <p><span className="text-muted">GRN number:</span> <strong className="text-ink">{done.grn_no}</strong></p>
            <p><span className="text-muted">Items received:</span> <strong className="text-ink">{done.items}</strong></p>
            <p><span className="text-muted">Total cost:</span> <strong className="text-ink">{formatPaisa(done.total_cost_paisa)}</strong></p>
            <p><span className="text-muted">Total Amount:</span> <strong className="text-ink">{formatPaisa(done.grand_total_paisa)}</strong></p>
            {invoiceNo.trim() && <p><span className="text-muted">Invoice No.:</span> <strong className="text-ink">{invoiceNo.trim()}</strong></p>}
            <p><span className="text-muted">Supplier:</span> <strong className="text-ink">{supplierName}</strong></p>
            <p className="text-muted">The stock is not on hand yet and the supplier payable has not moved. Post this GRN from Goods Receipts Posting to add the stock.</p>
            {benefitNote && <p className="text-muted">{benefitNote}</p>}
          </div>
          <div className="mt-5 flex flex-wrap gap-2">
            <Link href={`/retail/stock/label-templates?grn=${done.id}`} className={btnCls}>Print Labels</Link>
            <Link href="/retail/stock/posting" className={btnGhostCls}>Open Goods Receipts Posting</Link>
            <Link href="/retail/purchases" className={btnGhostCls}>Back to Goods Received Notes</Link>
            <button type="button" className={btnGhostCls} onClick={resetWizard}>
              Receive Another Delivery
            </button>
          </div>
        </Card>
        </div>
      </div>
    );
  }

  return (
    <div
      className="retail-neat retail-fit space-y-4"
      onKeyDown={(e) => handleEnterToNextField(e, next)}
    >
      <PageHeader
        title="Goods Receipt Note"
        subtitle="Record a supplier delivery in five steps. A Goods Receipt Note is created and received only at the final confirmation, then posted from Goods Receipts Posting to add the stock."
        back={{ href: "/retail/stock", label: "Stock", iconOnly: true }}
        actions={
          /* Close (✕) — the wizard's one clear exit (owner Dec 2:
             no close option on the purchase screens; the arrow
             dumped him on Stock). Returns to the Goods Received
             Note list this flow belongs to. The ← above stays the
             sidebar toggle (owner rule Nov 9). */
          <DialogCloseButton
            onClose={() => router.push("/retail/purchases")}
            label="Close — back to Goods Received Notes"
          />
        }
      />
      {/* (Train C + screens-audit) Bottom clearance — see lib/retail-grn-wizard-layout.ts: the fixed Asan FAB dock (92px) covered this page's bottom row at 1366x768; pb-32 on the scroll region lets the nav row scroll 36px clear — same geometry inside the fixed-height root (the document itself never scrolls now). */}
      <div className={`retail-scroll space-y-4 ${GRN_WIZARD_BOTTOM_CLEARANCE_CLASS}`}>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {draftWarning && (
        <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-sm text-amber-200 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{draftWarning}</span>
          <button type="button" onClick={() => setDraftWarning(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}

      <ol className="flex flex-wrap gap-2" aria-label="Receiving steps">
        {STEPS.map((label, i) => (
          <li key={label} className={`rounded-lg px-3 py-1.5 text-[13px] font-medium ${i === step ? "bg-grad-primary text-white" : i < step ? "bg-emerald-500/12 text-emerald-300" : "bg-inset text-muted"}`}>
            {i + 1}. {label}
          </li>
        ))}
      </ol>

      {step === 0 && (
        <Card title="Step 1 — Supplier">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Supplier">
              <input className={inputCls} value={supplierName} onChange={(e) => { setSupplierName(e.target.value); setSupplierId(null); }} placeholder="e.g. Metro Cash & Carry" />
            </Field>
            {suppliers.length > 0 && (
              <Field label="Or select an existing supplier">
                <select
                  className={selectCls}
                  value={supplierId ?? ""}
                  onChange={(e) => {
                    const s = suppliers.find((x) => x.id === e.target.value);
                    setSupplierId(s ? s.id : null);
                    if (s) setSupplierName(s.name);
                  }}
                >
                  <option value="">Select a supplier</option>
                  {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </Field>
            )}
            {branches.length > 0 && (
              <Field label="Branch (optional)">
                <select className={selectCls} value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                  <option value="">No specific branch</option>
                  {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </Field>
            )}
            {purchaseOrders.length > 0 && (
              <Field label="Purchase Order">
                <select className={selectCls} value={poId} onChange={(e) => setPoId(e.target.value)}>
                  <option value="">No purchase order — a standalone delivery</option>
                  {purchaseOrders.map((p) => <option key={p.id} value={p.id}>{p.po_no} · {p.supplier_name} ({p.status})</option>)}
                </select>
              </Field>
            )}
          </div>
          {/* (172, Candela C4) Supplier-bill depth: invoice, bill and
              payment details are recorded on the GRN, not in a notebook. */}
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field label="Invoice No.">
              <input className={inputCls} value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} placeholder="e.g. INV-2026-118" maxLength={60} />
            </Field>
            <Field label="Invoice Amount">
              <input className={inputCls} type="number" min="0" step="0.01" value={invoiceAmountRs} onChange={(e) => setInvoiceAmountRs(e.target.value)} placeholder="As billed by the supplier" />
            </Field>
            <Field label="Bill No.">
              <input className={inputCls} value={billNo} onChange={(e) => setBillNo(e.target.value)} placeholder="Supplier's bill number" maxLength={60} />
            </Field>
            <Field label="Bill Date">
              <input className={inputCls} type="date" value={billDate} onChange={(e) => setBillDate(e.target.value)} />
            </Field>
            <Field label="Due Date">
              <input className={inputCls} type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
            </Field>
            <Field label="Payment Mode">
              <select className={selectCls} value={paymentMode} onChange={(e) => setPaymentMode(e.target.value)}>
                <option value="">— Not recorded —</option>
                <option value="cash">Cash</option>
                <option value="credit">Credit</option>
              </select>
            </Field>
            <div className="sm:col-span-2">
              <Field label="Comments">
                <input className={inputCls} value={grnComments} onChange={(e) => setGrnComments(e.target.value)} placeholder="e.g. Paid half on delivery" maxLength={1000} />
              </Field>
            </div>
          </div>
        </Card>
      )}

      {step === 1 && (
        <Card title="Step 2 — Items">
          <div className="mb-4 flex max-w-lg gap-2">
            <input className={inputCls} placeholder="Scan barcode or search by name" value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); paged.reload(); } }} aria-label="Search products" />
            <button type="button" className={btnGhostCls} onClick={() => paged.reload()}>Search</button>
          </div>
          {products === null && <p className="text-sm text-muted">Loading products…</p>}
          {products !== null && visibleProducts.length === 0 && (
            <EmptyNote>No products found. Add the product in the retail catalog first, then receive its stock here.</EmptyNote>
          )}
          {/* Bounded internal scroll (Dec 1, owner: purchase
              screens must not scroll endlessly) — the product
              grid scrolls inside its box, the page stays put. */}
          <div className="grid max-h-[430px] gap-2 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3">
            {visibleProducts.map((p) => {
              const added = lines.some((l) => l.product.id === p.id);
              return (
                <button key={p.id} type="button" disabled={added} onClick={() => addProduct(p)} className="rounded-xl border border-line bg-inset/40 px-4 py-3 text-left transition brand-hover-border disabled:opacity-50">
                  <span className="block font-medium text-ink">{p.name}</span>
                  <span className="block text-xs text-muted">{p.sku}{p.barcode ? ` · ${p.barcode}` : ""} · {formatPaisa(netRetailPaisa(p))} · per {p.base_unit}{formatPacks(p.units ?? []) !== "—" ? ` · Pack: ${formatPacks(p.units ?? [])}` : ""}</span>
                  <span className="mt-1 block text-xs font-semibold text-emerald-300">{added ? "Added" : "Add to this delivery"}</span>
                </button>
              );
            })}
          </div>
          <ProductPager page={paged.page} total={paged.total} onPage={paged.setPage} />
          {lines.length > 0 && <p className="mt-4 text-sm text-muted">{lines.length} product{lines.length === 1 ? "" : "s"} selected for this delivery.</p>}
        </Card>
      )}

      {step === 2 && (
        <Card title="Step 3 — Quantities & Rates">
          <div className="space-y-4">
            {lines.length > 0 && (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={btnGhostCls}
                  onClick={() => setLines((cur) => cur.map((l) => ({ ...l, costRupees: paisaToRupeesInput(l.product.cost_paisa) })))}
                >
                  Clear Rates
                </button>
                <button
                  type="button"
                  className={btnGhostCls}
                  onClick={() => setLines((cur) => cur.map((l) => ({ ...l, qty: 1 })))}
                >
                  Clear Qty
                </button>
              </div>
            )}
            {/* Bounded internal scroll (Dec 1) — many lines scroll
                inside this box; the wizard page stays put. */}
            <div className="max-h-[560px] space-y-4 overflow-y-auto pr-1">
            {lines.map((l, li) => (
              <div key={l.product.id} className="rounded-2xl border border-line bg-inset/30 p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="font-medium text-ink">{l.product.name}</p>
                    <p className="text-xs text-muted">{l.product.sku} · stock is counted in {l.product.base_unit}</p>
                    {/* (DOE #25) Conversion detail — the same "1 Carton
                        = 12 pcs" the saved GRN detail shows, plus how
                        many whole packs this line's quantity is. */}
                    {formatConversions(l.product.units ?? [], l.product.base_unit).length > 0 && (
                      <p className="text-xs text-muted">
                        Conversion: {formatConversions(l.product.units ?? [], l.product.base_unit).join(" · ")}
                        {packQtyText(l) && <> · this line: {l.qty} {l.product.base_unit} = {packQtyText(l)}</>}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={btnGhostCls} onClick={() => toggleDetail(l.product.id)} aria-expanded={detailOpen[l.product.id] ?? false}>
                      {detailOpen[l.product.id] ? "Hide Product Detail" : "Show Product Detail"}
                    </button>
                    <button type="button" className={btnGhostCls} onClick={() => setLines((cur) => cur.filter((x) => x.product.id !== l.product.id))}>Delete</button>
                  </div>
                </div>
                {/* (DOE #21) Product detail expander — current stock,
                    average cost, last received cost and packs, the
                    detail Candela shows beside the line. */}
                {detailOpen[l.product.id] && (
                  <div className="mt-3 rounded-xl border border-line bg-panel px-3 py-2 text-sm">
                    {detailLoading && !productInfo ? (
                      <p className="text-muted">Loading product detail…</p>
                    ) : (() => {
                      const info = productInfo?.line_info[l.product.id];
                      if (!info) return <p className="text-muted">No detail available for this product yet.</p>;
                      const last = productInfo?.last_costs.find((c) => c.product_id === l.product.id);
                      return (
                        <div className="space-y-1">
                          <p><span className="text-muted">On hand:</span> <strong className="text-ink">{info.on_hand_qty} {info.base_unit}</strong>
                            <span className="text-muted"> · Avg cost: </span><strong className="text-ink">{info.avg_cost_paisa === null ? "—" : formatPaisa(info.avg_cost_paisa)}</strong>
                            <span className="text-muted"> · Retail: </span><strong className="text-ink">{info.retail_price_paisa === null ? "—" : formatPaisa(netRetailPaisa({ retail_price_paisa: info.retail_price_paisa, default_discount: info.default_discount }))}</strong></p>
                          <p><span className="text-muted">Last posted:</span> <strong className="text-ink">{last ? `${formatPaisa(last.cost_paisa)} (${last.grn_no}${last.received_at ? ` · ${last.received_at.slice(0, 10)}` : ""})` : "Never posted before"}</strong></p>
                          <p><span className="text-muted">Pack:</span> <strong className="text-ink">{formatPacks(info.packs)}</strong></p>
                        </div>
                      );
                    })()}
                  </div>
                )}
                <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <Field label={`Unit Qty (${l.product.base_unit})`}>
                    <span className="mt-1 flex items-center gap-2">
                      <button type="button" aria-label="Decrease quantity" className="h-11 w-11 shrink-0 rounded-xl border border-line bg-panel text-lg font-bold text-ink" onClick={() => updateLine(l.product.id, { qty: Math.max(0, Math.round((l.qty - 1) * 1000) / 1000) })}>−</button>
                      <input className={`${inputCls} mt-0 text-center`} type="number" min="0" step="0.001" value={l.qty} onChange={(e) => updateLine(l.product.id, { qty: Number(e.target.value) })} />
                      <button type="button" aria-label="Increase quantity" className="h-11 w-11 shrink-0 rounded-xl border border-line bg-panel text-lg font-bold text-ink" onClick={() => updateLine(l.product.id, { qty: Math.round((l.qty + 1) * 1000) / 1000 })}>+</button>
                    </span>
                  </Field>
                  <Field label="Cost">
                    <input className={inputCls} type="number" min="0" step="0.01" value={l.costRupees} onChange={(e) => updateLine(l.product.id, { costRupees: e.target.value })} />
                  </Field>
                  <Field label="Batch No.">
                    <input className={inputCls} value={l.batchNo} onChange={(e) => updateLine(l.product.id, { batchNo: e.target.value })} placeholder="e.g. B-2026-10" />
                  </Field>
                  <Field label="Expiry Date (optional)">
                    <input className={inputCls} type="date" value={l.expiryDate} onChange={(e) => updateLine(l.product.id, { expiryDate: e.target.value })} />
                  </Field>
                  <Field label="MFG Date">
                    <input className={inputCls} type="date" value={l.mfgDate} onChange={(e) => updateLine(l.product.id, { mfgDate: e.target.value })} />
                  </Field>
                </div>
                {/* (172, Candela C4) In-GRN discount + purchase tax +
                    line comment (this wizard is owner/supervisor only). */}
                <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <Field label="Discount %">
                    <input className={inputCls} type="number" min="0" max="100" step="0.01" value={l.discountPercent} onChange={(e) => updateLine(l.product.id, { discountPercent: e.target.value })} placeholder="0" />
                  </Field>
                  <Field label="Purchase Tax %">
                    <input className={inputCls} type="number" min="0" max="100" step="0.001" value={l.purchaseTaxPercent} onChange={(e) => updateLine(l.product.id, { purchaseTaxPercent: e.target.value })} placeholder="0" />
                  </Field>
                  <div className="sm:col-span-2">
                    <Field label="Comments">
                      <input className={inputCls} value={l.comment} onChange={(e) => updateLine(l.product.id, { comment: e.target.value })} placeholder="e.g. Fresh stock" maxLength={200} />
                    </Field>
                  </div>
                </div>
                <p className="mt-2 text-sm text-muted">
                  Total Amt: <strong className="text-ink">{formatPaisa(lineTotal(l))}</strong>
                  {lineDiscount(l) > 0 && <> · Discount {formatPaisa(lineDiscount(l))}</>}
                  {linePurchaseTax(l) > 0 && <> · Purchase Tax {formatPaisa(linePurchaseTax(l))}</>}
                  {" · "}Retail {formatPaisa(netRetailPaisa(l.product))}
                </p>
              </div>
            ))}
            </div>
            {lines.length === 0 && <EmptyNote>No products selected. Go back to the Items step and add at least one product.</EmptyNote>}
          </div>
        </Card>
      )}

      {(step === 3 || step === 4) && (
        <Card title={step === 3 ? "Step 4 — Preview" : "Step 5 — Confirm"}>
          <p className="rounded-xl border border-amber-500/30 bg-amber-500/[0.07] px-4 py-3 text-sm text-amber-200">
            Nothing is saved yet. The draft GRN is created only when you press
            “Confirm &amp; Receive Stock” (or “Hold” to hold it) on the Confirm step, and it is recorded
            as received in the same action. The stock is NOT added yet — it is added when the GRN is posted
            from Goods Receipts Posting.
          </p>
          <div className="mt-4 space-y-1 text-sm">
            <p><span className="text-muted">Supplier:</span> <strong className="text-ink">{supplierName || "—"}</strong></p>
            <p><span className="text-muted">Branch:</span> <strong className="text-ink">{branches.find((b) => b.id === branchId)?.name ?? "No specific branch"}</strong></p>
            {poId && <p><span className="text-muted">Purchase Order:</span> <strong className="text-ink">{purchaseOrders.find((p) => p.id === poId)?.po_no ?? poId}</strong></p>}
            {invoiceNo.trim() && <p><span className="text-muted">Invoice No.:</span> <strong className="text-ink">{invoiceNo.trim()}</strong></p>}
            {dueDate && <p><span className="text-muted">Due Date:</span> <strong className="text-ink">{dueDate}</strong></p>}
            {paymentMode && <p><span className="text-muted">Payment Mode:</span> <strong className="text-ink">{paymentMode === "cash" ? "Cash" : "Credit"}</strong></p>}
            {grnComments.trim() && <p><span className="text-muted">Comments:</span> <strong className="text-ink">{grnComments.trim()}</strong></p>}
          </div>
          <div className={`mt-4 ${tableWrapCls}`}>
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
                  <th className={thNumCls}>R Price</th>
                  <th className={thNumCls}>Total Amt</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l, li) => (
                  <tr key={l.product.id} className={`border-t border-line ${trCls}`}>
                    <td className={tdCls}><span className="font-medium text-ink">{l.product.name}</span> <span className="text-xs text-muted">{l.product.sku}</span>{formatConversions(l.product.units ?? [], l.product.base_unit).length > 0 && <span className="block text-xs text-muted">{formatConversions(l.product.units ?? [], l.product.base_unit).join(", ")}</span>}{l.comment.trim() && <span className="block text-xs text-muted">{l.comment.trim()}</span>}</td>
                    <td className={tdCls}>{l.batchNo.trim() || "No batch"}</td>
                    <td className={tdCls}>{l.mfgDate || "—"}</td>
                    <td className={tdCls}>{l.expiryDate || "—"}</td>
                    <td className={tdNumCls}>{l.qty} {l.product.base_unit}</td>
                    <td className={tdCls}>{formatPacks(l.product.units ?? [])}</td>
                    <td className={tdNumCls}>{formatPaisa(rupeesToPaisa(l.costRupees) ?? 0)}</td>
                    <td className={tdNumCls}>{lineDiscount(l) > 0 ? formatPaisa(lineDiscount(l)) : "—"}</td>
                    <td className={tdNumCls}>{linePurchaseTax(l) > 0 ? formatPaisa(linePurchaseTax(l)) : "—"}</td>
                    <td className={tdNumCls}>{formatPaisa(netRetailPaisa(l.product))}</td>
                    <td className={tdNumCls}>{formatPaisa(lineTotal(l))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {/* (172, Candela C4) Landed-cost expenses, advance tax and
              adjustment — editable on Preview, read on Confirm — with
              the live totals breakdown. Landed cost goes into the
              batch cost; purchase/advance tax do not. */}
          {step === 3 && (
            <div className="mt-5 border-t border-line pt-4">
              <p className="text-sm font-medium text-ink2">Landed-cost expenses, taxes &amp; adjustment</p>
              <div className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <Field label="Loading Expense">
                  <input className={inputCls} type="number" min="0" step="0.01" value={loadingRs} onChange={(e) => setLoadingRs(e.target.value)} placeholder="0" />
                </Field>
                <Field label="Freight Expense">
                  <input className={inputCls} type="number" min="0" step="0.01" value={freightRs} onChange={(e) => setFreightRs(e.target.value)} placeholder="0" />
                </Field>
                <Field label="Other Expense">
                  <input className={inputCls} type="number" min="0" step="0.01" value={otherRs} onChange={(e) => setOtherRs(e.target.value)} placeholder="0" />
                </Field>
                <Field label="Advance Tax %">
                  <input
                    className={inputCls}
                    type="number"
                    min="0"
                    max="100"
                    step="0.01"
                    value={advanceTaxPercent}
                    onChange={(e) => { setAdvanceTaxPercent(e.target.value); if (e.target.value.trim() !== "") setAdvanceTaxRs(""); }}
                    placeholder="0"
                  />
                </Field>
                <Field label="Val" hint="Advance Tax value in rupees.">
                  <input className={inputCls} type="number" min="0" step="0.01" value={advanceTaxRs} onChange={(e) => setAdvanceTaxRs(e.target.value)} placeholder="0" />
                </Field>
                <Field label="Adj. Amount">
                  <input className={inputCls} type="text" inputMode="decimal" value={adjAmountRs} onChange={(e) => setAdjAmountRs(e.target.value)} placeholder="0" />
                </Field>
              </div>
              <p className="mt-2 text-xs text-muted">Advance Tax: type a % to compute it from the net goods value, or type the Rs amount directly — the Rs amount is what is stored. Landed cost is added to the batch cost, so it raises the average cost; Purchase Tax and Advance Tax are shown on the bill but are not part of the cost.</p>
            </div>
          )}
          <div className="mt-4 space-y-1 text-sm">
            <p className="flex justify-between"><span className="text-muted">Goods total</span> <strong className="text-ink">{formatPaisa(goodsTotal)}</strong></p>
            {discountTotal > 0 && <p className="flex justify-between"><span className="text-muted">Discount</span> <strong className="text-ink">− {formatPaisa(discountTotal)}</strong></p>}
            {landedTotal > 0 && <p className="flex justify-between"><span className="text-muted">Landed cost (loading {formatPaisa(rupeesToPaisa(loadingRs) ?? 0)} · freight {formatPaisa(rupeesToPaisa(freightRs) ?? 0)} · other {formatPaisa(rupeesToPaisa(otherRs) ?? 0)})</span> <strong className="text-ink">+ {formatPaisa(landedTotal)}</strong></p>}
            {purchaseTaxTotal > 0 && <p className="flex justify-between"><span className="text-muted">Purchase Tax</span> <strong className="text-ink">+ {formatPaisa(purchaseTaxTotal)}</strong></p>}
            {advanceTaxPaisa > 0 && <p className="flex justify-between"><span className="text-muted">Advance Tax</span> <strong className="text-ink">+ {formatPaisa(advanceTaxPaisa)}</strong></p>}
            {(adjPaisa ?? 0) !== 0 && <p className="flex justify-between"><span className="text-muted">Adjustment</span> <strong className="text-ink">{(adjPaisa ?? 0) > 0 ? "+ " : "− "}{formatPaisa(Math.abs(adjPaisa ?? 0))}</strong></p>}
            <p className="flex justify-between border-t border-line pt-2 text-base font-semibold text-ink"><span>Total Amount</span> <span>{formatPaisa(grandTotal)}</span></p>
            {invoiceAmountPaisa !== null && invoiceAmountPaisa !== grandTotal && (
              <p className="text-xs text-amber-200">Invoice Amount {formatPaisa(invoiceAmountPaisa)} differs from the computed Total Amount by {formatPaisa(Math.abs(invoiceAmountPaisa - grandTotal))} — check the supplier's bill before receiving.</p>
            )}
          </div>
          {step === 4 && (
            <div className="mt-5 border-t border-line pt-4">
              <p className="text-sm font-medium text-ink2">Vendor scheme / benefit (optional)</p>
              <p className="mt-1 text-sm text-muted">
                If the supplier gave a benefit on this delivery, record it for rebate
                tracking. This does not change stock — free quantities are added as
                product lines in the Items step (at zero cost).
              </p>
              <div className="mt-3 grid gap-4 sm:grid-cols-2">
                <Field label="Benefit type">
                  <select className={inputCls} value={benefitType} onChange={(e) => setBenefitType(e.target.value)}>
                    <option value="">— None —</option>
                    <option value="free_qty">Free Quantity</option>
                    <option value="discount">Discount</option>
                    <option value="rebate_due">Rebate Due</option>
                  </select>
                </Field>
                <Field label="Description">
                  <input className={inputCls} value={benefitDescription} onChange={(e) => setBenefitDescription(e.target.value)} placeholder="e.g. Festive offer" />
                </Field>
                <Field label="Amount (Rs)">
                  <input className={inputCls} type="text" inputMode="decimal" value={benefitAmountRs} onChange={(e) => setBenefitAmountRs(e.target.value)} placeholder="0" />
                </Field>
                <Field label="Free quantity">
                  <input className={inputCls} type="text" inputMode="decimal" value={benefitQty} onChange={(e) => setBenefitQty(e.target.value)} placeholder="—" />
                </Field>
              </div>
            </div>
          )}
        </Card>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {step > 0 && (
          <button type="button" className={btnGhostCls} onClick={back} disabled={busy}>Previous Step</button>
        )}
        {step < 3 && (
          <button type="button" className={btnCls} onClick={next}>
            {step === 2 ? "Next Step — Preview" : "Next Step"}
          </button>
        )}
        {step === 3 && (
          <button type="button" className={btnCls} onClick={next}>Next Step — Confirm</button>
        )}
        {step === 4 && (
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btnCls} onClick={() => void confirmAndReceive()} disabled={busy}>
              {busy ? "Receiving…" : "Confirm & Receive Stock"}
            </button>
            <button type="button" className={btnGhostCls} onClick={() => void saveDraft()} disabled={busy}>
              {busy ? "Saving…" : "Hold"}
            </button>
          </div>
        )}
        <Link href="/retail/purchases" className="ml-auto text-sm text-muted transition hover:text-ink">Cancel and return to Goods Received Notes</Link>
      </div>
      </div>
    </div>
  );
}
