"use client";

// Retail barcode labels (038) — select products, set copies per
// product, and print. The barcode is a REAL Code 128-B barcode
// (lib/barcode-code128.ts + app/components/BarcodeSvg.tsx, 164,
// Phase 3 People/Shop) — the old CSS bars (lib/retail-stock.ts
// barcodeBars) were a visual pattern no scanner could read, and are
// gone. Print isolation follows the QR sheet pattern
// (QrPrintSheet.tsx): a scoped <style> keyed on .retail-label-print
// removes everything else only when printing.
//
// (DOE #28) Print in Sequence: opened from a GRN
// (?grn=<id>), the labels print in GRN line sequence order — the
// order the lines appear on the GRN — one copy per line product
// (copies stay editable). The order is the GRN line order itself,
// not a stored sequence number (sortByGrnSequence,
// lib/retail-stock.ts). Clearing the GRN order goes back to
// catalog order without losing the selection.
//
// Honest limit, stated on the page: the bars now encode the value
// correctly (verified by a decoder round-trip in the tests), but no
// physical scanner has been pointed at a printed label yet — the
// first real scan is still owed.

import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { apiGet } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { encodeCode128B } from "@/lib/barcode-code128";
import {
  defaultDiscountValueFromPayload,
  netUnitPriceAfterDefaultDiscount,
} from "@/lib/retail-schemes";
import { sortByGrnSequence } from "@/lib/retail-stock";
import { retailStickersHtml, type StickerLabel } from "@/lib/retail-stickers";
import {
  fetchRetailPrinterNames,
  sendRetailHtmlDirect,
} from "@/lib/retail-direct-print";
import BarcodeSvg from "../../../components/BarcodeSvg";
import {
  ProductPager,
  fetchProductsByIds,
  usePagedProducts,
} from "../../components/usePagedProducts";
import {
  Card,
  EmptyNote,
  ErrorBox,
  PageHeader,
  btnCls,
  btnGhostCls,
  inputCls,
} from "../../../components/ui";

interface ProductRow {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  retail_price_paisa: number;
  is_active: boolean;
  /** (170, Candela C2) No Barcode Print — the product is never
   *  printed on a label sheet. */
  no_barcode_print?: boolean;
  not_for_discount?: boolean;
  /** (owner Dec 6) The standing Default Discount (the products
   *  payload resolves it) — the shelf label prints the price the
   *  customer actually pays. */
  default_discount?:
    | { type: "flat_off"; amount_paisa: number }
    | { type: "percent_off"; percent: number }
    | null;
  units?: {
    barcode: string | null;
    unit_name?: string;
    retail_price_paisa?: number;
  }[];
  /** (171, Candela C3) Alternate barcodes — printable codes too. */
  alt_barcodes?: { barcode: string }[];
  /** (speed round 3) Distinct bin codes from the product's
   *  batches (bins=1), branch-scoped server-side. */
  bin_codes?: string[];
}

/** (owner Dec 6) The price a shelf label prints: net of the
 *  item's Default Discount (a Not For Discount item never nets —
 *  schemes never see its lines at sale time). */
function labelPricePaisa(p: ProductRow, code?: string): number {
  // (228, owner Dec 10 barcode test) Carton/pack label par usi
  // level ki price — piece wali nahi. Code nested unit ka ho to
  // unit retail price, warna product price.
  const unit = code
    ? (p.units ?? []).find((u) => u.barcode === code)
    : undefined;
  const gross =
    unit && typeof unit.retail_price_paisa === "number"
      ? unit.retail_price_paisa
      : p.retail_price_paisa;
  return p.not_for_discount === true
    ? gross
    : netUnitPriceAfterDefaultDiscount(
        gross,
        defaultDiscountValueFromPayload(p.default_discount),
      );
}

function labelUnitName(p: ProductRow, code: string): string | null {
  const unit = (p.units ?? []).find((u) => u.barcode === code);
  return unit?.unit_name ?? null;
}

/** Every code a label can print for this product: the primary
 *  barcode (or SKU when there is none), then pack-unit barcodes,
 *  then alternate barcodes. */
function printableCodes(p: ProductRow): string[] {
  const codes: string[] = [p.barcode || p.sku];
  for (const u of p.units ?? []) {
    if (u.barcode && !codes.includes(u.barcode)) codes.push(u.barcode);
  }
  for (const a of p.alt_barcodes ?? []) {
    if (!codes.includes(a.barcode)) codes.push(a.barcode);
  }
  return codes;
}

const LABEL_PRINT_CSS = `
@media print {
  @page { size: A4 portrait; margin: 8mm; }
  body:has(.retail-label-print) *:not(:has(.retail-label-print)):not(.retail-label-print):not(.retail-label-print *) {
    display: none !important;
  }
  body:has(.retail-label-print) *:has(.retail-label-print) {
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
  .retail-label-print { display: flex !important; flex-wrap: wrap; gap: 4mm; align-content: flex-start; }
  .retail-label { break-inside: avoid; page-break-inside: avoid; border: 1px solid #999 !important; }
}
@media screen {
  .retail-label-print { display: flex; flex-wrap: wrap; gap: 14px; align-content: flex-start; }
}
`;

function Label({ product, code, binCodes }: { product: ProductRow; code: string; binCodes?: string[] }) {
  // A code with characters outside printable ASCII cannot go in a
  // Code 128-B barcode — print the number alone instead of breaking
  // the whole sheet.
  let encodable = true;
  try {
    encodeCode128B(code);
  } catch {
    encodable = false;
  }
  return (
    <div
      className="retail-label flex flex-col items-center justify-between rounded-md border border-line bg-white px-2 py-2 text-center text-black"
      style={{ width: "52mm", height: "34mm" }}
    >
      <p className="w-full truncate text-[11px] font-semibold leading-tight">{product.name}{labelUnitName(product, code) ? ` — ${labelUnitName(product, code)}` : ""}</p>
      <p className="text-[15px] font-bold leading-tight">{formatPaisa(labelPricePaisa(product, code))}</p>
      {binCodes && binCodes.length > 0 && (
        <p className="w-full truncate text-[9px] leading-tight text-neutral-600">Bin {binCodes.join(", ")}</p>
      )}
      <div aria-hidden="true" className="flex h-[12mm] w-full items-stretch">
        {encodable ? (
          <BarcodeSvg value={code} height={28} moduleWidth={1} showValue={false} fluid />
        ) : (
          <span className="flex items-center justify-center text-[9px] text-neutral-500">
            Barcode cannot be drawn for this code — type the number below.
          </span>
        )}
      </div>
      <p className="text-[10px] tracking-[0.18em]">{code}</p>
    </div>
  );
}

export default function LabelsApp() {
  const searchParams = useSearchParams();
  // (DOE #28) ?grn=<id> — opened from a GRN detail page: print
  // the GRN's lines in GRN line sequence order.
  const grnId = searchParams.get("grn") ?? "";
  const [error, setError] = useState<string | null>(null);
  const [printNotice, setPrintNotice] = useState<string | null>(null);
  const [printing, setPrinting] = useState(false);
  // (speed round 3) Server page (100 rows) + server search, bins
  // riding the page (bins=1) — neither the whole catalog nor the
  // whole stock list downloads to open this screen. The selection
  // keeps the full product row per id, so paging/searching never
  // loses a chosen label.
  const paged = usePagedProducts<ProductRow>({ bins: "1" }, setError);
  const products = paged.loaded ? paged.rows : null;
  const query = paged.search;
  const setQuery = paged.setSearch;
  const [selected, setSelected] = useState<
    Map<string, { product: ProductRow; copies: number }>
  >(new Map());
  // (171, Candela C3) The code each selected product prints — the
  // primary barcode/SKU by default, switchable to a pack-unit or
  // alternate barcode in the row.
  const [codeByProduct, setCodeByProduct] = useState<Map<string, string>>(new Map());
  // (DOE #28) GRN line order (product ids, line order) when opened
  // from a GRN; null is plain catalog order.
  const [grnSequence, setGrnSequence] = useState<string[] | null>(null);
  const [grnNo, setGrnNo] = useState<string | null>(null);
  const [grnNote, setGrnNote] = useState<string | null>(null);
  const [grnBarDismissedFor, setGrnBarDismissedFor] = useState<string[] | null>(null);


  // (DOE #28) Opened from a GRN: load its lines and preselect one
  // copy of each line product, in GRN line order. Products the
  // catalog no longer has, and No-Barcode-Print products, drop out
  // of the sheet (the labelProducts filter below), never onto it.
  // A copy count the user already set is kept, never reset to 1.
  useEffect(() => {
    if (!grnId) return;
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{ grn: { grn_no: string; items: { product_id: string }[] } }>(
          `/api/retail/grns/${encodeURIComponent(grnId)}`,
        );
        if (!live) return;
        const ids = res.grn.items.map((i) => i.product_id);
        setGrnSequence(ids);
        setGrnNo(res.grn.grn_no);
        // (speed round 3) Only the GRN's own products are fetched
        // (by id, with bins) — not the whole catalog.
        const grnProducts = await fetchProductsByIds<ProductRow>(ids, { bins: "1" });
        if (!live) return;
        setSelected((cur) => {
          const next = new Map(cur);
          for (const product of grnProducts) {
            if (!next.has(product.id)) next.set(product.id, { product, copies: 1 });
          }
          return next;
        });
      } catch {
        if (live) setGrnNote("That GRN could not be loaded — select products manually.");
      }
    })();
    return () => { live = false; };
  }, [grnId]);

  const visible = products ?? [];

  // (DOE #28) In GRN-sequence mode the sheet follows the GRN line
  // order; otherwise it follows catalog order (name order, the
  // order the paged list reads in).
  const labelProducts = useMemo(() => {
    const chosen = [...selected.values()].map((e) => e.product);
    const ordered = grnSequence
      ? sortByGrnSequence(chosen, grnSequence)
      : chosen.sort((a, b) => a.name.localeCompare(b.name));
    const out: { product: ProductRow; copy: number; code: string }[] = [];
    for (const p of ordered) {
      // (170, Candela C2) A product flagged No Barcode Print after
      // it was selected drops out of the sheet, not onto it.
      if (p.no_barcode_print === true) continue;
      const copies = selected.get(p.id)?.copies ?? 0;
      const codes = printableCodes(p);
      const code = codeByProduct.get(p.id) ?? codes[0];
      for (let i = 0; i < copies; i++) out.push({ product: p, copy: i, code });
    }
    return out;
  }, [grnSequence, selected, codeByProduct]);

  // (237, owner Dec 14) Direct label printing: with a Label
  // printer configured (Settings -> Printers) the sheet goes
  // silently to it via QZ Tray (barcode bars stay real);
  // otherwise the browser print dialog as before.
  async function printLabels() {
    if (labelProducts.length === 0 || printing) return;
    setPrinting(true);
    setPrintNotice(null);
    try {
      const names = await fetchRetailPrinterNames();
      const labels: StickerLabel[] = labelProducts.map(({ product, code }) => ({
        name: `${product.name}${labelUnitName(product, code) ? ` — ${labelUnitName(product, code)}` : ""}`,
        pricePaisa: labelPricePaisa(product, code),
        code,
        // The preview's Bin line prints too (Dec 23 slip audit).
        binCodes: product.bin_codes,
      }));
      const sentTo = await sendRetailHtmlDirect({
        printer: names.label,
        html: retailStickersHtml(labels),
        role: "label",
      });
      if (sentTo) {
        setPrintNotice(`Labels sent to ${sentTo}.`);
      } else {
        window.print();
      }
    } catch {
      window.print();
    } finally {
      setPrinting(false);
    }
  }

  function setCopies(product: ProductRow, copies: number) {
    setSelected((cur) => {
      const next = new Map(cur);
      if (copies <= 0) next.delete(product.id);
      else next.set(product.id, { product, copies: Math.min(copies, 200) });
      return next;
    });
  }

  return (
    <div className="retail-neat retail-fit space-y-4">
      <style>{LABEL_PRINT_CSS}</style>
      <PageHeader
        title="Barcode Labels"
        subtitle="Select products, choose how many labels each one needs, then print. Each label shows the product name, the retail price and its barcode or SKU code."
        back={{ href: "/retail/stock", label: "Stock", iconOnly: true }}
        actions={
          <button type="button" className={btnCls} onClick={() => void printLabels()} disabled={labelProducts.length === 0 || printing}>
            {printing ? "Printing…" : "Print Labels"}
          </button>
        }
      />
      <div className="retail-scroll space-y-4">
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {printNotice && (
        <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300">{printNotice}</p>
      )}

      <Card title="Select Products">
        {grnSequence !== null && grnBarDismissedFor !== grnSequence && (
          <p className="mb-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-200 flex items-start justify-between gap-2">
            <span className="min-w-0 flex-1">
              Printing in GRN sequence{grnNo ? ` (${grnNo})` : ""} — the labels follow the GRN line order, one copy
              per line product. Change the copies below if you need more, or{" "}
              <button type="button" className="font-semibold underline" onClick={() => setGrnSequence(null)}>
                clear the GRN order
              </button>{" "}
              to go back to catalog order (your selection stays).
            </span>
            <button type="button" onClick={() => setGrnBarDismissedFor(grnSequence)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
          </p>
        )}
        {grnNote && (
          <p className="mb-3 text-sm text-amber-200 flex items-start justify-between gap-2">
            <span className="min-w-0 flex-1">{grnNote}</span>
            <button type="button" onClick={() => setGrnNote(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
          </p>
        )}
        <div className="mb-4 max-w-md">
          <input className={inputCls} placeholder="Search by name, SKU or barcode" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search products" />
        </div>
        {products === null && !error && <p className="text-sm text-muted">Loading products…</p>}
        {products !== null && visible.length === 0 && <EmptyNote>No products found.</EmptyNote>}
        <div
          className="space-y-2"
          onKeyDown={(e) => handleEnterToNextField(e, () => {})}
        >
          {visible.map((p) => {
            const copies = selected.get(p.id)?.copies ?? 0;
            // (170, Candela C2) No Barcode Print: the row is shown
            // but cannot be selected — the flag is the enforcement,
            // and hiding the product would hide why it is missing.
            const noPrint = p.no_barcode_print === true;
            return (
              <div key={p.id} className={`flex flex-wrap items-center gap-3 rounded-xl border border-line bg-inset/30 px-4 py-3 ${noPrint ? "opacity-60" : ""}`}>
                <label className="flex min-w-0 flex-1 items-center gap-3">
                  <input type="checkbox" checked={copies > 0} disabled={noPrint} onChange={(e) => setCopies(p, e.target.checked ? Math.max(copies, 1) : 0)} className="h-5 w-5 shrink-0" aria-label={`Select ${p.name} for labels`} />
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-ink">
                      {p.name}
                      {noPrint && (
                        <span className="ml-2 rounded-full bg-red-500/15 px-2 py-0.5 text-[11px] font-bold text-red-300">
                          No barcode print
                        </span>
                      )}
                    </span>
                    <span className="block text-xs text-muted">{p.sku}{p.barcode ? ` · Barcode ${p.barcode}` : " · No barcode — SKU is used"} · {formatPaisa(labelPricePaisa(p))}</span>
                  </span>
                </label>
                <label className="flex items-center gap-2 text-sm text-muted">
                  Copies
                  <input type="number" min="0" max="200" value={copies} disabled={noPrint} onChange={(e) => setCopies(p, Number(e.target.value))} className="w-20 rounded-lg border border-line bg-inset px-2 py-1.5 text-center text-ink disabled:opacity-40" aria-label={`Copies for ${p.name}`} />
                </label>
                {printableCodes(p).length > 1 && (
                  <label className="flex items-center gap-2 text-sm text-muted">
                    Code
                    <select
                      value={codeByProduct.get(p.id) ?? printableCodes(p)[0]}
                      disabled={noPrint}
                      onChange={(e) => {
                        const code = e.target.value;
                        setCodeByProduct((cur) => {
                          const next = new Map(cur);
                          next.set(p.id, code);
                          return next;
                        });
                      }}
                      className="max-w-44 rounded-lg border border-line bg-inset px-2 py-1.5 text-ink disabled:opacity-40"
                      aria-label={`Barcode to print for ${p.name}`}
                    >
                      {printableCodes(p).map((c) => (
                        <option key={c} value={c}>
                          {c === (p.barcode || p.sku)
                            ? `${c} (main)`
                            : labelUnitName(p, c)
                              ? `${c} (${labelUnitName(p, c)} — ${formatPaisa(labelPricePaisa(p, c))})`
                              : c}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            );
          })}
        </div>
        <ProductPager page={paged.page} total={paged.total} onPage={paged.setPage} />
        <p className="mt-3 text-sm text-muted">
          {labelProducts.length} label{labelProducts.length === 1 ? "" : "s"} ready to print. The bars are a real
          Code 128 barcode — scan one with any barcode scanner to check it reads the product code. The printed
          number under the bars is the same code, to type by hand. A physical scan has not been done yet, so
          scan the first printed label before printing a full batch.
        </p>
      </Card>

      {labelProducts.length > 0 && (
        <Card title="Label Preview">
          <div className="retail-label-print">
            {labelProducts.map(({ product, copy, code }) => (
              <Label key={`${product.id}-${code}-${copy}`} product={product} code={code} binCodes={product.bin_codes} />
            ))}
          </div>
          <div className="mt-5">
            <button type="button" className={btnGhostCls} onClick={() => void printLabels()} disabled={printing}>{printing ? "Printing…" : "Print Labels"}</button>
          </div>
        </Card>
      )}
      </div>
    </div>
  );
}
