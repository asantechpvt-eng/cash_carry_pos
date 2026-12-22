"use client";

// Import popup (dashboard #50, Dec 22, 2026) — Supplier, Supplier
// Ledger, Customer and Customer Ledger files exported from this
// software import back in. One shared button + popup for the four
// screens: pick the CSV / Excel file, see the preview (new /
// duplicate / error counts and the first rows), choose Skip or
// Update for duplicates (directory only), then Import. The server
// (POST /api/retail/import/[kind]) is owner-only and re-plans the
// same file at commit, so the preview is exactly what lands.
// English only, compact, fits 1366px.
import { useEffect, useRef, useState } from "react";
import { formatPaisa } from "@/lib/money";
import { readStoredRetailBranch } from "@/lib/retail-branch-selection";
import {
  DialogCloseButton,
  ErrorBox,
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
  useEscapeClose,
} from "../../components/ui";

export type PartyImportKind =
  | "customers"
  | "suppliers"
  | "customer-ledger"
  | "supplier-ledger";

interface PreviewRow {
  rowNumber: number;
  name?: string;
  partyName?: string | null;
  phone?: string | null;
  date?: string;
  type?: string;
  ref?: string;
  description?: string;
  debitPaisa?: number;
  creditPaisa?: number;
  balancePaisa?: number | null;
  openingPaisa?: number;
  balanceSkippedPaisa?: number;
  action: string;
  existingName?: string | null;
  message?: string | null;
}

interface ImportResponse {
  kind: PartyImportKind;
  mode: "preview" | "commit";
  branch: { id: string; name: string | null } | null;
  totalDataRows: number;
  counts: {
    new: number;
    duplicate: number;
    update?: number;
    error: number;
    openingTotalPaisa?: number;
    balanceSkippedCount?: number;
    balanceSkippedPaisa?: number;
    debitTotalPaisa?: number;
    creditTotalPaisa?: number;
    netSignedPaisa?: number;
    partiesToCreate?: number;
  };
  errors: { row: number; message: string }[];
  errorCount: number;
  warnings: { row: number; message: string }[];
  parties?: { name: string; phone: string | null; willCreate: boolean }[];
  headingParty?: { name: string; phone: string | null } | null;
  previewRows: PreviewRow[];
  applied?: {
    created?: number;
    updated?: number;
    skipped?: number;
    imported?: number;
    partiesCreated?: number;
  };
}

const TITLES: Record<PartyImportKind, string> = {
  customers: "Import Customers",
  suppliers: "Import Suppliers",
  "customer-ledger": "Import Customer Ledger",
  "supplier-ledger": "Import Supplier Ledger",
};

function subtitle(kind: PartyImportKind): string {
  switch (kind) {
    case "customers":
      return "Pick the Customers CSV or Excel export. New customers are added with their Outstanding as the opening balance. A customer who already exists (same phone or name) is skipped or updated — the live balance never changes from this file.";
    case "suppliers":
      return "Pick the Suppliers CSV or Excel export. New suppliers are added with their Payable as the opening balance. A supplier who already exists (same phone or name) is skipped or updated — the live balance never changes from this file.";
    case "customer-ledger":
      return "Pick one customer's ledger CSV or Excel export. Entries already in the ledger are skipped, so importing the same file again changes nothing. No cash moves — balances only.";
    case "supplier-ledger":
      return "Pick one supplier's ledger CSV or Excel export. Entries already in the ledger are skipped, so importing the same file again changes nothing. No cash moves — balances only.";
  }
}

function actionLabel(row: PreviewRow): { text: string; cls: string } {
  switch (row.action) {
    case "create":
      return { text: "New", cls: "bg-emerald-500/[0.12] text-emerald-300" };
    case "import":
      return { text: "Will import", cls: "bg-emerald-500/[0.12] text-emerald-300" };
    case "update":
      return { text: "Already exists — update", cls: "bg-amber-500/[0.12] text-amber-300" };
    case "skip-duplicate":
      return {
        text: row.date ? "Already in ledger — skip" : "Already exists — skip",
        cls: "bg-raised text-muted",
      };
    default:
      return { text: "Error — will not import", cls: "bg-red-500/[0.12] text-red-300" };
  }
}

export function PartyImportButton({
  kind,
  party = null,
  onImported,
}: {
  kind: PartyImportKind;
  /** The party open on the ledger screen, when one is selected —
   *  pre-fills the import target. */
  party?: { id: string; name: string; phone: string } | null;
  onImported?: () => void;
}) {
  const [role, setRole] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let live = true;
    void fetch("/api/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (live) setRole((d?.role as string | undefined) ?? null);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  // Importing writes opening balances / ledger entries — owner
  // only, on screen and on the server.
  if (role !== "owner") return null;
  return (
    <>
      <button
        type="button"
        className={`${btnGhostCls} whitespace-nowrap`}
        onClick={() => setOpen(true)}
      >
        Import
      </button>
      {open && (
        <PartyImportPopup
          kind={kind}
          party={party}
          onClose={() => setOpen(false)}
          onImported={onImported}
        />
      )}
    </>
  );
}

function PartyImportPopup({
  kind,
  party,
  onClose,
  onImported,
}: {
  kind: PartyImportKind;
  party: { id: string; name: string; phone: string } | null;
  onClose: () => void;
  onImported?: () => void;
}) {
  const isLedger = kind === "customer-ledger" || kind === "supplier-ledger";
  const partyWord = kind.startsWith("customer") ? "Customer" : "Supplier";
  const [file, setFile] = useState<File | null>(null);
  const [choice, setChoice] = useState<"skip" | "update">("skip");
  const [partyName, setPartyName] = useState(party?.name ?? "");
  const [partyPhone, setPartyPhone] = useState(party?.phone ?? "");
  const [busy, setBusy] = useState<"preview" | "commit" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportResponse | null>(null);
  const [result, setResult] = useState<ImportResponse | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  useEscapeClose(true, () => {
    if (!busy) onClose();
  });

  const send = async (mode: "preview" | "commit", withFile: File, withChoice: "skip" | "update") => {
    setBusy(mode);
    setError(null);
    try {
      const form = new FormData();
      form.set("file", withFile);
      form.set("mode", mode);
      form.set("duplicateChoice", withChoice);
      const branch = readStoredRetailBranch();
      if (branch) form.set("branchId", branch);
      if (isLedger) {
        const unchanged =
          party !== null &&
          partyName.trim() === party.name &&
          partyPhone.trim() === party.phone;
        if (unchanged) form.set("partyId", party.id);
        if (partyName.trim()) form.set("partyName", partyName.trim());
        if (partyPhone.trim()) form.set("partyPhone", partyPhone.trim());
      }
      const res = await fetch(`/api/retail/import/${kind}`, {
        method: "POST",
        body: form,
      });
      const data = (await res.json().catch(() => null)) as
        | ImportResponse
        | { error?: string }
        | null;
      if (!res.ok || !data || !("counts" in data)) {
        throw new Error(
          (data as { error?: string } | null)?.error ??
            "The file could not be imported. Check the file and try again.",
        );
      }
      if (mode === "preview") {
        setPreview(data);
        setResult(null);
        // An Excel ledger export names its party in the heading —
        // show it in the boxes so the target is plain to see.
        if (isLedger && data.headingParty && !partyName.trim()) {
          setPartyName(data.headingParty.name);
          if (data.headingParty.phone) setPartyPhone(data.headingParty.phone);
        }
      } else {
        setResult(data);
        setPreview(data);
        onImported?.();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "The file could not be imported.");
      if (mode === "preview") setPreview(null);
    } finally {
      setBusy(null);
    }
  };

  const counts = preview?.counts;
  const canCommit =
    file !== null &&
    preview !== null &&
    result === null &&
    !busy &&
    (counts?.new ?? 0) + (counts?.duplicate ?? 0) > 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/60 p-4 am-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={TITLES[kind]}
    >
      <div className="my-6 w-[min(880px,96vw)] rounded-xl border border-line bg-panel p-4 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-bold text-ink">{TITLES[kind]}</h2>
            <p className="mt-0.5 text-xs leading-relaxed text-muted">
              {subtitle(kind)}
            </p>
          </div>
          <DialogCloseButton
            onClose={() => {
              if (!busy) onClose();
            }}
            label={`Close ${TITLES[kind]}`}
          />
        </div>

        <ErrorBox error={error} onDismiss={() => setError(null)} />

        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="min-w-56 flex-1 text-sm text-muted">
            CSV or Excel file
            <input
              ref={fileRef}
              type="file"
              accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className={`${inputCls} file:mr-3 file:rounded-lg file:border-0 file:bg-emerald-600 file:px-3 file:py-1 file:text-sm file:font-bold file:text-white`}
              aria-label="CSV or Excel file to import"
              onClick={(e) => {
                // Allow picking the same file again after a result.
                e.currentTarget.value = "";
              }}
              onChange={(e) => {
                const picked = e.target.files?.[0] ?? null;
                setFile(picked);
                setPreview(null);
                setResult(null);
                if (picked) void send("preview", picked, choice);
              }}
            />
          </label>
          {!isLedger && (
            <fieldset className="text-sm text-muted">
              <legend className="mb-1">If the {partyWord.toLowerCase()} already exists</legend>
              <div className="flex gap-2">
                {(["skip", "update"] as const).map((value) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={choice === value}
                    className={`min-h-10 rounded-xl border px-3.5 py-2 text-sm font-bold transition ${
                      choice === value
                        ? "border-emerald-500/60 bg-emerald-500/[0.12] text-emerald-200"
                        : "border-line text-muted hover:bg-raised hover:text-ink"
                    }`}
                    onClick={() => {
                      setChoice(value);
                      setResult(null);
                      if (file) void send("preview", file, value);
                    }}
                  >
                    {value === "skip" ? "Skip" : "Update details"}
                  </button>
                ))}
              </div>
            </fieldset>
          )}
        </div>

        {isLedger && (
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="text-sm text-muted">
              {partyWord} name
              <input
                type="text"
                className={inputCls}
                value={partyName}
                maxLength={120}
                placeholder={`Which ${partyWord.toLowerCase()} does this ledger belong to?`}
                aria-label={`${partyWord} name`}
                onChange={(e) => {
                  setPartyName(e.target.value);
                  setPreview(null);
                  setResult(null);
                }}
              />
            </label>
            <label className="text-sm text-muted">
              {partyWord} phone (optional)
              <input
                type="text"
                className={inputCls}
                value={partyPhone}
                maxLength={40}
                placeholder="e.g. 0300 1234567"
                aria-label={`${partyWord} phone`}
                onChange={(e) => {
                  setPartyPhone(e.target.value);
                  setPreview(null);
                  setResult(null);
                }}
              />
            </label>
            <p className="text-xs leading-relaxed text-muted sm:col-span-2">
              An Excel export names its {partyWord.toLowerCase()} in the file
              heading — the boxes fill themselves. A CSV export does not, so
              pick the {partyWord.toLowerCase()} on the ledger screen first or
              write the name here. A {partyWord.toLowerCase()} who does not
              exist yet is created.
            </p>
          </div>
        )}

        {busy === "preview" && (
          <p className="mt-3 text-sm text-muted">Reading the file…</p>
        )}

        {preview && counts && (
          <div className="mt-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="rounded-full bg-emerald-500/[0.12] px-2.5 py-1 font-bold text-emerald-300">
                {isLedger ? `${counts.new} entries to import` : `${counts.new} new`}
              </span>
              <span className="rounded-full bg-raised px-2.5 py-1 font-bold text-muted">
                {counts.duplicate} duplicate{counts.duplicate === 1 ? "" : "s"}
                {!isLedger && choice === "update" && counts.duplicate > 0
                  ? " — details will update"
                  : " — will skip"}
              </span>
              {counts.error > 0 && (
                <span className="rounded-full bg-red-500/[0.12] px-2.5 py-1 font-bold text-red-300">
                  {counts.error} error row{counts.error === 1 ? "" : "s"} — will not import
                </span>
              )}
              {preview.branch?.name && (
                <span className="rounded-full bg-raised px-2.5 py-1 font-semibold text-muted">
                  Branch: {preview.branch.name}
                </span>
              )}
              {isLedger && preview.parties && preview.parties.length > 0 && (
                <span className="rounded-full bg-raised px-2.5 py-1 font-semibold text-muted">
                  {preview.parties
                    .map(
                      (p) =>
                        `${p.name}${p.phone ? ` · ${p.phone}` : ""}${p.willCreate ? " (new — will be created)" : ""}`,
                    )
                    .join("  ·  ")}
                </span>
              )}
            </div>

            {!isLedger && (counts.balanceSkippedCount ?? 0) > 0 && (
              <p className="mt-2 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-3 py-2 text-sm text-amber-200">
                {counts.balanceSkippedCount} existing{" "}
                {partyWord.toLowerCase()}
                {counts.balanceSkippedCount === 1 ? "" : "s"} carry a balance
                in the file ({formatPaisa(Math.abs(counts.balanceSkippedPaisa ?? 0))} in
                total). That balance will <strong>not</strong> be applied —
                the live balance stays exactly as it is.
              </p>
            )}
            {isLedger && counts.new > 0 && (
              <p className="mt-2 text-sm text-muted">
                Debit total{" "}
                <strong className="text-red-500">
                  {formatPaisa(counts.debitTotalPaisa ?? 0)}
                </strong>
                {" · "}Credit total{" "}
                <strong className="text-emerald-600">
                  {formatPaisa(counts.creditTotalPaisa ?? 0)}
                </strong>
                {" · "}Balance change{" "}
                <strong className="text-ink">
                  {(counts.netSignedPaisa ?? 0) < 0 ? "−" : "+"}
                  {formatPaisa(Math.abs(counts.netSignedPaisa ?? 0))}
                </strong>
              </p>
            )}

            {preview.warnings.length > 0 && (
              <ul className="mt-2 space-y-1 text-sm text-amber-200">
                {preview.warnings.slice(0, 5).map((w, i) => (
                  <li key={i}>{w.message}</li>
                ))}
              </ul>
            )}
            {preview.errors.length > 0 && (
              <ul className="mt-2 max-h-28 space-y-1 overflow-y-auto text-sm text-red-300">
                {preview.errors.slice(0, 10).map((e, i) => (
                  <li key={i}>{e.message}</li>
                ))}
                {preview.errorCount > 10 && (
                  <li>…and {preview.errorCount - 10} more error rows.</li>
                )}
              </ul>
            )}

            {preview.previewRows.length > 0 && (
              <div className={`${tableWrapCls} mt-3 max-h-72 overflow-y-auto`}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Row</th>
                      {isLedger ? (
                        <>
                          <th className={thCls}>Date</th>
                          <th className={thCls}>Description</th>
                          <th className={thNumCls}>Debit</th>
                          <th className={thNumCls}>Credit</th>
                        </>
                      ) : (
                        <>
                          <th className={thCls}>{partyWord}</th>
                          <th className={thCls}>Phone</th>
                          <th className={thNumCls}>
                            {kind === "customers" ? "Outstanding" : "Payable"}
                          </th>
                        </>
                      )}
                      <th className={thCls}>What will happen</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.previewRows.map((row) => {
                      const label = actionLabel(row);
                      return (
                        <tr key={row.rowNumber} className={trCls}>
                          <td className={tdCls}>{row.rowNumber}</td>
                          {isLedger ? (
                            <>
                              <td className={`${tdCls} whitespace-nowrap`}>{row.date}</td>
                              <td className={tdCls}>
                                {row.description || row.type || "—"}
                                {row.ref ? (
                                  <span className="block text-xs text-muted">
                                    Ref: {row.ref}
                                  </span>
                                ) : null}
                              </td>
                              <td className={`${tdNumCls} font-semibold text-red-500`}>
                                {row.debitPaisa ? formatPaisa(row.debitPaisa) : "—"}
                              </td>
                              <td className={`${tdNumCls} font-semibold text-emerald-600`}>
                                {row.creditPaisa ? formatPaisa(row.creditPaisa) : "—"}
                              </td>
                            </>
                          ) : (
                            <>
                              <td className={`${tdCls} font-semibold`}>{row.name}</td>
                              <td className={tdCls}>{row.phone ?? "—"}</td>
                              <td className={tdNumCls}>
                                {row.balancePaisa === null || row.balancePaisa === undefined
                                  ? "—"
                                  : `${row.balancePaisa < 0 ? "−" : ""}${formatPaisa(Math.abs(row.balancePaisa))}`}
                              </td>
                            </>
                          )}
                          <td className={tdCls}>
                            <span
                              className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-bold ${label.cls}`}
                            >
                              {label.text}
                            </span>
                            {row.message && (
                              <span className="mt-0.5 block max-w-64 text-xs leading-snug text-muted">
                                {row.message}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {preview.totalDataRows > preview.previewRows.length && (
              <p className="mt-1.5 text-xs text-muted">
                Showing the first {preview.previewRows.length} of{" "}
                {preview.totalDataRows} rows.
              </p>
            )}
          </div>
        )}

        {result?.applied && (
          <p className="mt-3 rounded-xl border border-emerald-500/30 bg-emerald-500/[0.06] px-3 py-2 text-sm font-semibold text-emerald-200">
            Import done
            {isLedger
              ? ` — ${result.applied.imported ?? 0} entries imported, ${result.applied.skipped ?? 0} duplicates skipped${(result.applied.partiesCreated ?? 0) > 0 ? `, ${result.applied.partiesCreated} new ${partyWord.toLowerCase()} created` : ""}.`
              : ` — ${result.applied.created ?? 0} new, ${result.applied.updated ?? 0} updated, ${result.applied.skipped ?? 0} skipped.`}
            {result.errorCount > 0
              ? ` ${result.errorCount} error row${result.errorCount === 1 ? "" : "s"} did not import — fix ${result.errorCount === 1 ? "it" : "them"} in the file and import again.`
              : ""}
          </p>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          {file && !result && (
            <button
              type="button"
              className={btnGhostCls}
              disabled={busy !== null}
              onClick={() => void send("preview", file, choice)}
            >
              {busy === "preview" ? "Reading…" : "Preview again"}
            </button>
          )}
          <button
            type="button"
            className={btnGhostCls}
            disabled={busy !== null}
            onClick={onClose}
          >
            {result ? "Done" : "Cancel"}
          </button>
          {!result && (
            <button
              type="button"
              className={`${btnCls} whitespace-nowrap`}
              disabled={!canCommit}
              onClick={() => file && void send("commit", file, choice)}
            >
              {busy === "commit" ? "Importing…" : "Import"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
