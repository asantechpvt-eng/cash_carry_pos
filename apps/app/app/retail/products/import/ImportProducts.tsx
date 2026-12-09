"use client";

// Bulk import for the Retail Catalog — /retail/products/import.
// Two deliberate steps, mirroring the product form's Preview →
// Confirm rule: choosing a file only PARSES it in the browser and
// shows a preview report (rows parsed, per-row errors, duplicates by
// SKU/barcode flagged). NOTHING is written until the "Import N
// products" button is clicked; the commit then POSTs one product
// per valid row and reports the exact success/failure counts.

import { useEffect, useRef, useState } from "react";
import { apiGet, apiPost } from "@/lib/client";
import { formatPaisa, rupeesToPaisa } from "@/lib/money";
import {
  buildProductPayload,
  importableRows,
  parseRetailImportCsv,
  type ImportPreview,
  type RetailProductRow,
} from "@/lib/retail-catalog";
import {
  Card,
  EmptyNote,
  ErrorBox,
  Field,
  PageHeader,
  Pill,
  btnCls,
  btnGhostCls,
  inputCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
} from "../../../components/ui";

interface CommitResult {
  succeeded: number;
  failed: { line: number; sku: string; message: string }[];
}

const TEMPLATE_CSV = [
  "sku,barcode,name,brand,category,cost_price,retail_price,wholesale_price,base_unit,is_active,unit_name,unit_factor,unit_barcode,unit_retail_price,unit_wholesale_price",
  "PEP-500,8961100000000,Pepsi 500ml,Pepsi,Drinks,60,80,72,piece,true,Carton,12,8961100000017,900,840",
].join("\n");

export default function ImportProducts() {
  const [csv, setCsv] = useState("");
  const [existing, setExisting] = useState<{ sku: string; barcode: string | null }[]>([]);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CommitResult | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // The existing catalog drives duplicate detection in the preview.
  useEffect(() => {
    apiGet<{ products: RetailProductRow[] }>("/api/retail/products?light=1")
      .then((d) =>
        setExisting((d.products ?? []).map((p) => ({ sku: p.sku, barcode: p.barcode }))),
      )
      .catch(() => setExisting([]));
  }, []);

  async function onFile() {
    const file = fileRef.current?.files?.[0];
    if (!file) return;
    setCsv(await file.text());
    setPreview(null);
    setResult(null);
  }

  function onPreview() {
    setError(null);
    setResult(null);
    if (!csv.trim()) {
      setError("Choose a CSV file or paste CSV text first.");
      return;
    }
    setPreview(parseRetailImportCsv(csv, existing));
  }

  /** THE ONLY WRITE PATH — one POST per importable row, after the
   *  shop has seen the preview report and clicked Import. */
  async function onCommit() {
    if (!preview) return;
    const rows = importableRows(preview);
    setBusy(true);
    setError(null);
    let succeeded = 0;
    const failed: CommitResult["failed"] = [];
    for (const row of rows) {
      try {
        await apiPost("/api/retail/products?light=1", buildProductPayload(row.draft));
        succeeded++;
      } catch (e) {
        failed.push({
          line: row.line,
          sku: row.draft.sku,
          message: e instanceof Error ? e.message : "Import failed",
        });
      }
    }
    setResult({ succeeded, failed });
    setBusy(false);
    // Refresh the duplicate baseline so a second preview is honest.
    apiGet<{ products: RetailProductRow[] }>("/api/retail/products?light=1")
      .then((d) =>
        setExisting((d.products ?? []).map((p) => ({ sku: p.sku, barcode: p.barcode }))),
      )
      .catch(() => undefined);
  }

  function downloadTemplate() {
    const blob = new Blob([TEMPLATE_CSV], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "retail-products-template.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  const ready = preview ? importableRows(preview) : [];
  const errorRows = preview?.rows.filter((r) => r.errors.length > 0) ?? [];
  const dupRows = preview?.rows.filter((r) => r.duplicate) ?? [];

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Bulk Import Products"
        subtitle="Load the catalog from a spreadsheet. The file is checked first and a preview report is shown — nothing is saved until you confirm the import."
        back={{ href: "/retail/products", label: "Product Definition", iconOnly: true }}
        actions={
          <button type="button" onClick={downloadTemplate} className={btnGhostCls}>
            Download template
          </button>
        }
      />

      <div className="retail-scroll space-y-4">
      <Card title="Import products from CSV">
        <p className="text-sm text-muted">
          Required columns: <code>sku, name, retail_price</code>. Optional:{" "}
          <code>barcode, brand, category, cost_price, wholesale_price, base_unit,
          is_active</code> and one pack size per row via{" "}
          <code>unit_name, unit_factor, unit_barcode, unit_retail_price,
          unit_wholesale_price</code>. Prices are in rupees. CSV files only.
        </p>
        <div className="mt-4 space-y-4">
          <Field label="CSV file">
            <input ref={fileRef} type="file" accept=".csv,text/csv" onChange={() => void onFile()} className={inputCls} />
          </Field>
          <Field label="…or paste CSV">
            <textarea
              value={csv}
              onChange={(e) => { setCsv(e.target.value); setPreview(null); setResult(null); }}
              rows={8}
              className={`${inputCls} font-mono text-sm`}
              placeholder={"sku,name,retail_price\nPEP-500,Pepsi 500ml,80"}
            />
          </Field>
          <button type="button" disabled={!csv.trim()} onClick={onPreview} className={btnCls}>
            Preview import
          </button>
          <ErrorBox error={error} onDismiss={() => setError(null)} />
          {preview?.fatal && <ErrorBox error={preview.fatal} />}
        </div>
      </Card>

      {preview && !preview.fatal && (
        <Card
          title="Import preview report"
          action={
            <button
              type="button"
              disabled={busy || ready.length === 0}
              onClick={() => void onCommit()}
              className={btnCls}
            >
              {busy ? "Importing…" : `Import ${ready.length} product${ready.length === 1 ? "" : "s"}`}
            </button>
          }
        >
          <p className="text-sm text-muted">
            {preview.rows.length} row{preview.rows.length === 1 ? "" : "s"} parsed ·{" "}
            <span className="text-ink2">{ready.length} ready to import</span> ·{" "}
            {errorRows.length} with errors · {dupRows.length} duplicate
            {dupRows.length === 1 ? "" : "s"} (skipped). Nothing has been saved yet.
          </p>
          {preview.rows.length === 0 ? (
            <div className="mt-4">
              <EmptyNote>The file has a header but no product rows.</EmptyNote>
            </div>
          ) : (
            <div className={`${tableWrapCls} mt-4`}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thNumCls}>Line</th>
                    <th className={thCls}>SKU</th>
                    <th className={thCls}>Name</th>
                    <th className={thNumCls}>Retail</th>
                    <th className={thCls}>Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {preview.rows.map((r) => (
                    <tr key={r.line} className={trCls}>
                      <td className={tdNumCls}>{r.line}</td>
                      <td className={`${tdCls} font-medium`}>{r.draft.sku || "—"}</td>
                      <td className={tdCls}>{r.draft.name || "—"}</td>
                      <td className={tdNumCls}>
                        {r.draft.retailPrice && rupeesToPaisa(r.draft.retailPrice) !== null
                          ? formatPaisa(rupeesToPaisa(r.draft.retailPrice) ?? 0)
                          : r.draft.retailPrice || "—"}
                      </td>
                      <td className={tdCls}>
                        {r.errors.length > 0 ? (
                          <span className="space-y-1">
                            <Pill tone="red">Error</Pill>
                            <span className="block text-xs text-red-300">{r.errors.join(" ")}</span>
                          </span>
                        ) : r.duplicate ? (
                          <span className="space-y-1">
                            <Pill tone="amber">Duplicate — skipped</Pill>
                            <span className="block text-xs text-muted">{r.duplicate}</span>
                          </span>
                        ) : (
                          <Pill tone="green">Ready</Pill>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {result && (
        <Card title="Import result">
          <ul className="tnum space-y-1.5 text-sm">
            <li>Products imported: <strong>{result.succeeded}</strong></li>
            <li>Products failed: <strong>{result.failed.length}</strong></li>
          </ul>
          {result.failed.length > 0 && (
            <ul className="mt-3 space-y-1 text-sm text-red-300">
              {result.failed.map((f) => (
                <li key={f.line}>Line {f.line} (SKU {f.sku}): {f.message}</li>
              ))}
            </ul>
          )}
        </Card>
      )}
      </div>
    </div>
  );
}
