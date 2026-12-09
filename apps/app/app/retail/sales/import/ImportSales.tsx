"use client";

// Load Sales CSV (190, Candela completion T7 — Candela O2) —
// /retail/sales/import. For a shop moving from another system:
// historical bills land as completed sales flagged `imported`.
// Two deliberate steps like the product import: choosing a
// file only PARSES it in the browser (the same pure parser
// the server runs) and shows a preview — bills, lines, totals,
// per-row problems. NOTHING is written until "Import N bills"
// is clicked; the commit POSTs the CSV once to
// /api/retail/sales/import and reports the exact outcome.
// Re-importing the same file is safe: bills already present
// are skipped.

import { useRef, useState } from "react";
import { saleMethodDisplayLabel } from "@/lib/retail-split";
import { formatPaisa } from "@/lib/money";
import {
  parseSalesImportCsv,
  type SalesImportParseResult,
} from "@/lib/retail-sales-import";
import {
  Card,
  EmptyNote,
  ErrorBox,
  PageHeader,
  btnCls,
  btnGhostCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
} from "../../../components/ui";

interface ImportOutcome {
  imported: number;
  skippedExisting: number;
  skipped: { billRef: string; reason: string }[];
  warnings: string[];
  rowErrors: { line: number; message: string }[];
}

const TEMPLATE_CSV = [
  "bill_ref,date,customer_name,customer_phone,payment_method,product_code,qty,rate_rs",
  "INV-1,2026-11-05,Ali Raza,0300-1234567,cash,8961100000000,2,150.50",
  "INV-1,2026-11-05,Ali Raza,0300-1234567,cash,PEP-500,1,80",
  "INV-2,2026-11-06,Bilal Ahmed,,credit,8961100000000,5,150",
].join("\n");

function todayKarachi(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(
    new Date(),
  );
}

export default function ImportSales() {
  const [csv, setCsv] = useState("");
  const [fileName, setFileName] = useState("");
  const [preview, setPreview] = useState<SalesImportParseResult | null>(null);
  const [deductStock, setDeductStock] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ImportOutcome | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  function onFile(file: File | null) {
    setError(null);
    setResult(null);
    setPreview(null);
    if (!file) return;
    setFileName(file.name);
    void file.text().then((text) => {
      setCsv(text);
      setPreview(parseSalesImportCsv(text, todayKarachi()));
    });
  }

  const bills = preview && "bills" in preview ? preview.bills : [];
  const rowErrors = preview && "bills" in preview ? preview.errors : [];
  const previewError = preview && "error" in preview ? preview.error : null;
  const totalLines = bills.reduce((a, b) => a + b.lines.length, 0);
  const totalPaisa = bills.reduce((a, b) => a + b.totalPaisa, 0);

  async function onImport() {
    if (bills.length === 0) return;
    setError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/retail/sales/import", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ csv, deductStock }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "The import could not be completed.");
      setResult(data as ImportOutcome);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The import could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  function downloadTemplate() {
    const blob = new Blob([TEMPLATE_CSV], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "sales-import-template.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Load Sales (CSV)"
        subtitle="Bring historical bills from your previous system. Each bill becomes a completed sale on its own date, marked as imported. Products are matched by barcode or SKU, customers by phone or exact name — nothing is created for you. Importing the same file twice is safe: bills already loaded are skipped."
        back={{ href: "/retail/sales", label: "Sales", iconOnly: true }}
        tone="light"
      />
      <div className="retail-scroll space-y-4">
      <ErrorBox error={error} onDismiss={() => setError(null)} />

      <Card title="Choose the CSV file">
        <p className="mb-4 text-sm text-muted">
          Columns: <span className="font-mono text-xs">bill_ref, date, customer_name, customer_phone, payment_method, product_code, qty, rate_rs</span> —
          one row per item sold; rows with the same bill_ref form one bill. Payment methods: cash, card, credit, jazzcash, easypaisa, bank_transfer, cash_on_delivery.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <input
            ref={fileRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={(e) => onFile(e.target.files?.[0] ?? null)}
            aria-label="Sales CSV file"
          />
          <button type="button" className={btnCls} onClick={() => fileRef.current?.click()}>
            Choose CSV file
          </button>
          <button type="button" className={btnGhostCls} onClick={downloadTemplate}>
            Download template
          </button>
          {fileName && <span className="text-sm text-muted">{fileName}</span>}
        </div>
        <label className="mt-4 flex items-start gap-2 text-sm text-ink2">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={deductStock}
            onChange={(e) => setDeductStock(e.target.checked)}
            aria-label="Deduct stock for imported sales"
          />
          <span>
            Deduct stock for these sales
            <span className="block text-xs text-muted">
              Off (the usual choice): only the sales history is loaded — stock stays as counted. On: each imported line also takes its quantity out of stock (oldest expiry first); a shortfall is reported, never forced negative.
            </span>
          </span>
        </label>
      </Card>

      {previewError && (
        <Card title="Preview">
          <EmptyNote>{previewError}</EmptyNote>
        </Card>
      )}

      {preview && !previewError && (
        <Card title="Preview">
          <p className="mb-4 text-sm text-muted">
            {bills.length} bills · {totalLines} lines · {formatPaisa(totalPaisa)} in total.
            {rowErrors.length > 0 && ` ${rowErrors.length} row problem${rowErrors.length === 1 ? "" : "s"} — those bills are left out (listed below).`}
          </p>
          {rowErrors.length > 0 && (
            <ul className="mb-4 list-disc space-y-1 pl-5 text-sm text-red-300">
              {rowErrors.slice(0, 20).map((e, i) => (
                <li key={i}>Line {e.line}: {e.message}</li>
              ))}
              {rowErrors.length > 20 && <li>…and {rowErrors.length - 20} more.</li>}
            </ul>
          )}
          {bills.length > 0 && (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Bill</th>
                    <th className={thCls}>Date</th>
                    <th className={thCls}>Customer</th>
                    <th className={thCls}>Payment</th>
                    <th className={thNumCls}>Lines</th>
                    <th className={thNumCls}>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {bills.slice(0, 50).map((b) => (
                    <tr key={b.billRef} className={`border-t border-line ${trCls}`}>
                      <td className={tdCls}>{b.billRef}</td>
                      <td className={tdCls}>{b.date}</td>
                      <td className={tdCls}>{b.customerName ?? "Walking Customer"}</td>
                      <td className={tdCls}>{saleMethodDisplayLabel(b.paymentMethod)}</td>
                      <td className={tdNumCls}>{b.lines.length}</td>
                      <td className={tdNumCls}>{formatPaisa(b.totalPaisa)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {bills.length > 50 && (
                <p className="mt-2 text-xs text-muted">Showing the first 50 of {bills.length} bills.</p>
              )}
            </div>
          )}
          <div className="mt-5">
            <button type="button" className={btnCls} disabled={busy || bills.length === 0} onClick={() => void onImport()}>
              {busy ? "Importing…" : `Import ${bills.length} bill${bills.length === 1 ? "" : "s"}`}
            </button>
          </div>
        </Card>
      )}

      {result && (
        <Card title="Import result">
          <p className="text-sm text-ink2">
            Imported {result.imported} bill{result.imported === 1 ? "" : "s"}.
            {result.skippedExisting > 0 && ` ${result.skippedExisting} already loaded (skipped).`}
            {result.skipped.length > 0 && ` ${result.skipped.length} skipped:`}
          </p>
          {result.skipped.length > 0 && (
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted">
              {result.skipped.map((s, i) => (
                <li key={i}>Bill {s.billRef}: {s.reason}</li>
              ))}
            </ul>
          )}
          {result.warnings.length > 0 && (
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-amber-200">
              {result.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          )}
        </Card>
      )}
      </div>
    </div>
  );
}
