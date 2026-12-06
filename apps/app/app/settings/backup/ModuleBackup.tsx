"use client";

// Per-module CSV backup & import (owner only — same gate as the full
// backup above). Each module: Download CSV (what you have now) ·
// Template (blank file with an example row) · Import (upload →
// preview the exact new/update/error counts → confirm). Money in the
// files is RUPEES. An import never deletes anything, and a blank cell
// leaves the current value as it is.

import { useState } from "react";
import { MODULES, MODULE_META, type ModuleName } from "@/lib/module-csv";
import { Card, ErrorBox, btnCls, btnGhostCls, inputCls } from "../../components/ui";

interface ImportResult {
  ok: boolean;
  module: ModuleName;
  creates: number;
  updates: number;
  skipped: number;
  errors: { row: number; message: string }[];
  details: string[];
}

interface ModuleState {
  file: File | null;
  preview: ImportResult | null;
  applied: ImportResult | null;
  busy: "" | "preview" | "apply";
  error: string | null;
}

const EMPTY: ModuleState = {
  file: null,
  preview: null,
  applied: null,
  busy: "",
  error: null,
};

function ResultPanel({ result, applied }: { result: ImportResult; applied: boolean }) {
  return (
    <div
      className={
        applied
          ? "space-y-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm"
          : "space-y-2 rounded-xl border border-line bg-inset/40 px-4 py-3 text-sm"
      }
    >
      <p className={applied ? "font-medium text-emerald-300" : "font-medium text-ink"}>
        {applied ? "Import complete: " : "This file would: "}
        <span className="tnum">
          {result.creates} new · {result.updates} updated
          {result.skipped > 0 ? ` · ${result.skipped} skipped` : ""}
          {result.errors.length > 0 ? ` · ${result.errors.length} rows with errors` : ""}
        </span>
      </p>
      {result.details.map((d) => (
        <p key={d} className="text-muted">
          {d}
        </p>
      ))}
      {result.errors.length > 0 && (
        <div>
          <p className="font-medium text-red-300">
            {applied
              ? "These rows were NOT imported:"
              : "These rows have problems — they will not be imported:"}
          </p>
          <ul className="mt-1 max-h-48 list-disc space-y-0.5 overflow-y-auto pl-5 text-red-200/90">
            {result.errors.map((e, i) => (
              <li key={`${e.row}-${i}`}>
                Row {e.row}: {e.message}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function ModuleCard({ module }: { module: ModuleName }) {
  const meta = MODULE_META[module];
  const [state, setState] = useState<ModuleState>(EMPTY);
  const patch = (p: Partial<ModuleState>) => setState((s) => ({ ...s, ...p }));

  async function send(kind: "preview" | "apply") {
    if (!state.file) return;
    patch({ busy: kind, error: null, applied: null });
    try {
      const form = new FormData();
      form.append("file", state.file);
      const res = await fetch(`/api/settings/backup/modules/${module}/${kind}`, {
        method: "POST",
        body: form,
      });
      const data = (await res.json().catch(() => ({}))) as
        | ImportResult
        | { error?: string };
      if (!res.ok || !("creates" in data)) {
        throw new Error(
          ("error" in data && data.error) || `Request failed (${res.status})`,
        );
      }
      if (kind === "preview") patch({ preview: data as ImportResult, busy: "" });
      else patch({ applied: data as ImportResult, preview: null, busy: "" });
    } catch (e) {
      patch({
        busy: "",
        error: e instanceof Error ? e.message : "Something went wrong",
      });
    }
  }

  const nothingToApply =
    state.preview !== null &&
    state.preview.creates + state.preview.updates === 0;

  return (
    <Card title={meta.label}>
      <div className="space-y-4">
        <p className="text-sm leading-relaxed text-muted">{meta.blurb}</p>
        <div className="flex flex-wrap items-center gap-2">
          <a className={btnCls} href={`/api/settings/backup/modules/${module}/export`}>
            Download CSV
          </a>
          <a
            className={btnGhostCls}
            href={`/api/settings/backup/modules/${module}/template`}
          >
            Blank template
          </a>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-64 flex-1">
            <input
              className={inputCls}
              type="file"
              accept=".csv,text/csv"
              aria-label={`Choose a ${meta.label} CSV file to import`}
              onChange={(e) =>
                patch({
                  file: e.target.files?.[0] ?? null,
                  preview: null,
                  applied: null,
                  error: null,
                })
              }
            />
          </div>
          <button
            type="button"
            className={btnGhostCls}
            disabled={!state.file || state.busy !== ""}
            onClick={() => send("preview")}
          >
            {state.busy === "preview" ? "Checking…" : "Preview import"}
          </button>
          {state.preview && (
            <button
              type="button"
              className={btnCls}
              disabled={state.busy !== "" || nothingToApply}
              onClick={() => send("apply")}
            >
              {state.busy === "apply"
                ? "Importing…"
                : `Import now (${state.preview.creates} new, ${state.preview.updates} updated)`}
            </button>
          )}
        </div>
        {state.preview && nothingToApply && (
          <p className="text-xs text-faint">
            Nothing to import — every row is either already up to date,
            skipped, or has an error listed below.
          </p>
        )}
        <ErrorBox error={state.error} />
        {state.preview && <ResultPanel result={state.preview} applied={false} />}
        {state.applied && <ResultPanel result={state.applied} applied />}
      </div>
    </Card>
  );
}

// CSV modules that are restaurant-suite lists — a retail-family
// tenant's catalog/stock live in the retail suite, so these cards
// never render for it. Customers, Suppliers and Staff are shared.
const RETAIL_HIDDEN_MODULES = new Set<ModuleName>([
  "items",
  "ingredients",
  "recipes",
]);

export default function ModuleBackup({
  retailFamily = false,
}: {
  retailFamily?: boolean;
}) {
  const modules = MODULES.filter(
    (m) => !retailFamily || !RETAIL_HIDDEN_MODULES.has(m),
  );
  return (
    <div className="space-y-6">
      <Card title="Back up or import one thing at a time (CSV)">
        <div className="space-y-2 text-sm leading-relaxed text-muted">
          <p>
            Each list below can be downloaded as a spreadsheet (CSV) file,
            edited, and imported back. All prices and rates in the files are
            in <strong className="text-ink2">rupees</strong>. Importing{" "}
            <strong className="text-ink2">never deletes anything</strong> — a
            row in the file updates the matching record, a new row is added,
            and anything not in the file is left exactly as it is. A blank
            cell means “leave the current value as it is”.
          </p>
          <p>
            <strong className="text-ink2">
              {retailFamily ? "Sales" : "Orders"}, payments and stock movements
              cannot be imported
            </strong>{" "}
            — they are your live business records and their figures must
            always tie. They come back only through a full Restore above
            (and {retailFamily ? "sales" : "orders"} can be downloaded any
            time from Reports). Expenses are download-only for the same
            reason.
          </p>
        </div>
      </Card>

      {modules.map((m) => (
        /* The anchor lets a working screen deep-link its own module
         * (Train 41: "Import ingredients (CSV)" on the Ingredients
         * tab lands the owner on this exact card, gate untouched). */
        <div key={m} id={`module-import-${m}`} className="scroll-mt-6">
          <ModuleCard module={m} />
        </div>
      ))}

      <Card title="Expenses (download only)">
        <div className="space-y-4">
          <p className="text-sm leading-relaxed text-muted">
            Every expense with its date, branch, category, amount in rupees,
            how it was paid and its status — for your records or your
            accountant. There is no import for expenses: they are part of
            the books.
          </p>
          <a className={btnCls} href="/api/settings/backup/modules/expenses/export">
            Download expenses CSV
          </a>
        </div>
      </Card>
    </div>
  );
}
