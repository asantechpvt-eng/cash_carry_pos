"use client";

// Backup & Import (owner only — the page and the APIs both gate it).
// Export: PIN-confirmed ZIP download of the whole tenant dataset —
// data.json plus the item photos inside a media/ folder.
// Restore: pick a file → server validates it against THIS restaurant
// and returns the exact counts → owner types the restaurant name +
// PIN → the server first saves a safety snapshot of the current data
// (a ZIP in the same format, downloadable from the result), then
// replaces SETUP data only. Orders/invoice history are never
// changed by a restore; the copy below says so in plain words.
// Below this component, ModuleBackup renders the per-module CSV
// export / import cards.

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Card, ErrorBox, Field, btnCls, btnDangerCls, inputCls } from "../../components/ui";

interface Summary {
  branches: number;
  floors: number;
  tables: number;
  taxProfiles: number;
  paymentMethods: number;
  serviceCharges: number;
  categories: number;
  menuItems: number;
  itemVariants: number;
  addonGroups: number;
  itemAddons: number;
  deals: number;
  discountRules: number;
  discountReasons: number;
  customers: number;
  suppliers: number;
  ingredients: number;
  recipes: number;
  staff: number;
  kitchenStations: number;
  inventorySections: number;
  expenseCategories: number;
  expenseTemplates: number;
  employeeProfiles: number;
  historyOrders: number;
  historyTruncated: boolean;
}

interface CheckResult {
  tenantName: string;
  fileTenantName: string;
  exportedAt: string | null;
  summary: Summary;
  bundleFormat?: "zip" | "json";
  mediaInBundle?: number;
}

interface SectionResult {
  restored: number;
  removed: number;
  switchedOff: number;
}

interface RestoreResponse {
  ok: boolean;
  snapshot: string;
  media?: { written: number; skipped: number };
  result: {
    sections: Record<string, SectionResult>;
    staffCreated: number;
    staffSkipped: number;
    staffSkippedNoRole: string[];
    employeeProfilesRestored?: number;
    employeeProfilesSkipped?: number;
  };
}

const SUMMARY_ROWS: [keyof Summary, string][] = [
  ["branches", "Branches"],
  ["floors", "Floors"],
  ["tables", "Tables"],
  ["taxProfiles", "Tax profiles"],
  ["paymentMethods", "Payment methods"],
  ["serviceCharges", "Service charges"],
  ["categories", "Menu categories"],
  ["menuItems", "Menu items"],
  ["itemVariants", "Item variants"],
  ["addonGroups", "Add-on groups"],
  ["itemAddons", "Add-ons"],
  ["deals", "Deals"],
  ["discountRules", "Discount rules"],
  ["discountReasons", "Discount reasons"],
  ["customers", "Customers"],
  ["suppliers", "Suppliers"],
  ["ingredients", "Ingredients"],
  ["recipes", "Recipes"],
  ["kitchenStations", "Kitchen stations"],
  ["inventorySections", "Inventory sections"],
  ["expenseCategories", "Expense categories"],
  ["expenseTemplates", "Recurring expenses"],
  ["employeeProfiles", "Staff salary profiles"],
  ["staff", "Staff accounts (list only)"],
];

const SECTION_LABELS: Record<string, string> = {
  branches: "Branches",
  floors: "Floors",
  tables: "Tables",
  tax_profiles: "Tax profiles",
  payment_methods: "Payment methods",
  service_charges: "Service charges",
  categories: "Menu categories",
  menu_items: "Menu items",
  item_variants: "Item variants",
  addon_groups: "Add-on groups",
  item_addons: "Add-ons",
  discount_reasons: "Discount reasons",
  discount_rules: "Discount rules",
  deals: "Deals",
  deal_items: "Deal contents",
  recipes: "Recipes",
  recipe_lines: "Recipe lines",
  customers: "Customers",
  suppliers: "Suppliers",
  ingredients: "Ingredients",
  kitchen_stations: "Kitchen stations",
  category_stations: "Category → kitchen routing",
  inventory_sections: "Inventory sections",
  expense_categories: "Expense categories",
  expense_templates: "Recurring expenses",
  employee_profiles: "Staff salary profiles",
};

// Summary/section rows that are restaurant-suite setup data — a
// retail-family tenant's backup never carries them, so its restore
// summary does not list them.
const RETAIL_HIDDEN_SUMMARY_KEYS = new Set<keyof Summary>([
  "floors",
  "tables",
  "serviceCharges",
  "categories",
  "menuItems",
  "itemVariants",
  "addonGroups",
  "itemAddons",
  "deals",
  "discountRules",
  "discountReasons",
  "ingredients",
  "recipes",
  "kitchenStations",
  "inventorySections",
]);
const RETAIL_HIDDEN_SECTION_KEYS = new Set([
  "floors",
  "tables",
  "service_charges",
  "categories",
  "menu_items",
  "item_variants",
  "addon_groups",
  "item_addons",
  "discount_reasons",
  "discount_rules",
  "deals",
  "deal_items",
  "recipes",
  "recipe_lines",
  "ingredients",
  "kitchen_stations",
  "category_stations",
  "inventory_sections",
]);

export default function BackupManager({
  retailFamily = false,
}: {
  /** Retail-family wording + no restaurant-suite rows (035). */
  retailFamily?: boolean;
}) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);

  // Export state
  const [exportPin, setExportPin] = useState("");
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportDone, setExportDone] = useState<string | null>(null);

  // Restore state
  const [file, setFile] = useState<File | null>(null);
  const [check, setCheck] = useState<CheckResult | null>(null);
  const [checkErrors, setCheckErrors] = useState<string[]>([]);
  const [checkBusy, setCheckBusy] = useState(false);
  const [confirmName, setConfirmName] = useState("");
  const [restorePin, setRestorePin] = useState("");
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restored, setRestored] = useState<RestoreResponse | null>(null);

  async function downloadBackup() {
    setExportError(null);
    setExportDone(null);
    setExportBusy(true);
    try {
      const res = await fetch("/api/settings/backup/export", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pin: exportPin }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `Download failed (${res.status})`);
      }
      const blob = await res.blob();
      const disposition = res.headers.get("Content-Disposition") ?? "";
      const match = /filename="([^"]+)"/.exec(disposition);
      const name = match?.[1] ?? "asantech-backup.zip";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setExportPin("");
      setExportDone(
        retailFamily
          ? `Backup downloaded (${name}). Keep the file somewhere safe — it contains your shop setup, customers, suppliers and staff list.`
          : `Backup downloaded (${name}). Keep the file somewhere safe — it contains your full menu, item photos, customers and sales history.`,
      );
    } catch (e) {
      setExportError(e instanceof Error ? e.message : "Download failed");
    } finally {
      setExportBusy(false);
    }
  }

  async function checkFile() {
    if (!file) return;
    setCheckBusy(true);
    setCheck(null);
    setCheckErrors([]);
    setRestored(null);
    setRestoreError(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/settings/backup/restore/validate", {
        method: "POST",
        body: form,
      });
      const data = (await res.json().catch(() => ({}))) as
        | (CheckResult & { ok: true })
        | { ok: false; errors?: string[]; error?: string };
      if (!res.ok || !("summary" in data)) {
        const errs =
          "errors" in data && data.errors
            ? data.errors
            : [("error" in data && data.error) || `Check failed (${res.status})`];
        setCheckErrors(errs);
        return;
      }
      setCheck(data as CheckResult);
    } catch (e) {
      setCheckErrors([e instanceof Error ? e.message : "Check failed"]);
    } finally {
      setCheckBusy(false);
    }
  }

  async function runRestore() {
    if (!file || !check) return;
    setRestoreBusy(true);
    setRestoreError(null);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("confirmName", confirmName);
      form.append("pin", restorePin);
      const res = await fetch("/api/settings/backup/restore", {
        method: "POST",
        body: form,
      });
      const data = (await res.json().catch(() => ({}))) as
        | RestoreResponse
        | { ok: false; errors?: string[]; error?: string };
      if (!res.ok || !("snapshot" in data)) {
        const msg =
          "errors" in data && data.errors
            ? data.errors.join(" ")
            : ("error" in data && data.error) || `Restore failed (${res.status})`;
        throw new Error(msg);
      }
      setRestored(data as RestoreResponse);
      setRestorePin("");
      router.refresh();
    } catch (e) {
      setRestoreError(e instanceof Error ? e.message : "Restore failed");
    } finally {
      setRestoreBusy(false);
    }
  }

  const nameMatches =
    check !== null &&
    confirmName.trim().toLowerCase() === check.tenantName.trim().toLowerCase();

  return (
    <div className="space-y-6">
      <Card title="Download a full backup">
        <div className="space-y-4">
          <p className="text-sm leading-relaxed text-muted">
            {retailFamily ? (
              <>
                One ZIP file with your shop&apos;s setup: branches, tax
                profiles, payment methods, customers, suppliers, expense
                categories, settings, and your staff list with salary
                profiles — and your sales history, included for reference.
              </>
            ) : (
              <>
                One ZIP file with your whole restaurant: branches, floors and
                tables, the full menu (categories, items, variants, add-ons and
                deals), customers, suppliers, inventory ingredients, sections
                and recipes, kitchen stations, expense categories, tax profiles,
                payment methods, settings, your staff list with salary profiles —
                your item photos inside the same file — and your orders &amp;
                invoices history, included for reference.
              </>
            )}
          </p>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
            <li>
              <strong className="text-ink2">Passwords are never exported</strong>{" "}
              — after a restore, staff passwords and PINs are set again in
              Settings → Staff. They are never in the file.
            </li>
            <li>
              Your FBR API token is a secret and is{" "}
              <strong className="text-ink2">not</strong> in the file.
            </li>
            <li>
              Older backups (a single .json file, without photos) can still
              be restored below.
            </li>
          </ul>
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-44">
              <Field label="Your PIN">
                <input
                  className={inputCls}
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  value={exportPin}
                  onChange={(e) => setExportPin(e.target.value)}
                  placeholder="4–6 digits"
                />
              </Field>
            </div>
            <button
              type="button"
              className={btnCls}
              disabled={exportBusy || !/^\d{4,6}$/.test(exportPin)}
              onClick={downloadBackup}
            >
              {exportBusy ? "Preparing…" : "Download backup"}
            </button>
          </div>
          <ErrorBox error={exportError} />
          {exportDone && (
            <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300">
              {exportDone}
            </p>
          )}
        </div>
      </Card>

      <Card title="Restore from a backup">
        <div className="space-y-4">
          <p className="text-sm leading-relaxed text-muted">
            Restoring brings back your <strong className="text-ink2">setup</strong>{" "}
            from a backup file:{" "}
            {retailFamily
              ? "branches, tax profiles, payment methods, customers, suppliers and settings"
              : "menu, prices, tables, customers, suppliers, recipes and settings"}{" "}
            will match the file. Read this before you restore:
          </p>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
            <li>
              <strong className="text-ink2">
                Your orders and sales history are NEVER changed by a restore.
              </strong>{" "}
              Old bills always stay exactly as they were rung up.
            </li>
            <li>
              Before anything changes, the server saves a{" "}
              <strong className="text-ink2">safety copy</strong> of your
              current data, so a restore can be undone by restoring that
              copy.
            </li>
            <li>
              Records that your sales history depends on are{" "}
              <strong className="text-ink2">switched off, not deleted</strong>,
              when the file doesn&apos;t have them. Branches are only ever
              switched off.
            </li>
            <li>
              Staff accounts in the file that don&apos;t exist yet are created{" "}
              <strong className="text-ink2">switched off, with no password</strong>{" "}
              — switch them on and set passwords in Settings → Staff.
              Existing staff accounts are never changed, and your own account
              is never touched.
            </li>
            <li>
              Current stock quantities are counted from stock movements, not
              setup — a restore does not change stock levels.
              {!retailFamily && (
                <>
                  {" "}
                  Recipes <em>are</em> restored.
                </>
              )}
            </li>
          </ul>

          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-64 flex-1">
              <Field label="Backup file (.zip or .json)">
                <input
                  ref={fileRef}
                  className={inputCls}
                  type="file"
                  accept=".zip,.json,application/zip,application/json"
                  onChange={(e) => {
                    setFile(e.target.files?.[0] ?? null);
                    setCheck(null);
                    setCheckErrors([]);
                    setRestored(null);
                  }}
                />
              </Field>
            </div>
            <button
              type="button"
              className={btnCls}
              disabled={!file || checkBusy}
              onClick={checkFile}
            >
              {checkBusy ? "Checking…" : "Check this file"}
            </button>
          </div>

          {checkErrors.length > 0 && (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-300">
              <p className="font-medium">This file cannot be restored:</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">
                {checkErrors.map((err) => (
                  <li key={err}>{err}</li>
                ))}
              </ul>
            </div>
          )}

          {check && (
            <div className="space-y-4">
              <div className="rounded-xl border border-line bg-inset/40 px-4 py-3 text-sm text-muted">
                Backup of <strong className="text-ink">{check.fileTenantName}</strong>
                {check.exportedAt && (
                  <>
                    {" "}· exported{" "}
                    {new Date(check.exportedAt).toLocaleString("en-GB")}
                  </>
                )}
                {check.bundleFormat === "zip" && (
                  <>
                    {" "}· ZIP bundle
                    {check.mediaInBundle
                      ? ` with ${check.mediaInBundle} photo${check.mediaInBundle === 1 ? "" : "s"}`
                      : ""}
                  </>
                )}
                {check.bundleFormat === "json" && (
                  <> · older JSON backup (no photos inside)</>
                )}
                . Restoring it will replace the setup below with the
                file&apos;s version:
              </div>
              <div className="grid gap-x-8 gap-y-1 sm:grid-cols-2 lg:grid-cols-3">
                {SUMMARY_ROWS.filter(
                  ([key]) => !retailFamily || !RETAIL_HIDDEN_SUMMARY_KEYS.has(key),
                ).map(([key, label]) => (
                  <div
                    key={key}
                    className="flex items-baseline justify-between gap-3 border-b border-line/60 py-1.5 text-sm"
                  >
                    <span className="text-muted">{label}</span>
                    <span className="tnum font-medium text-ink">
                      {check.summary[key] as number}
                    </span>
                  </div>
                ))}
                <div className="flex items-baseline justify-between gap-3 border-b border-line/60 py-1.5 text-sm">
                  <span className="text-muted">
                    Orders &amp; invoices in the file (reference only — never
                    restored)
                  </span>
                  <span className="tnum font-medium text-ink">
                    {check.summary.historyOrders}
                    {check.summary.historyTruncated ? "+" : ""}
                  </span>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <Field
                  label={`Type your ${retailFamily ? "shop" : "restaurant"} name to confirm: ${check.tenantName}`}
                >
                  <input
                    className={inputCls}
                    type="text"
                    autoComplete="off"
                    value={confirmName}
                    onChange={(e) => setConfirmName(e.target.value)}
                    placeholder={check.tenantName}
                  />
                </Field>
                <Field label="Your PIN">
                  <input
                    className={inputCls}
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    value={restorePin}
                    onChange={(e) => setRestorePin(e.target.value)}
                    placeholder="4–6 digits"
                  />
                </Field>
              </div>
              <ErrorBox error={restoreError} />
              <button
                type="button"
                className={btnDangerCls + " px-4 py-2.5 text-base"}
                disabled={
                  restoreBusy || !nameMatches || !/^\d{4,6}$/.test(restorePin)
                }
                onClick={runRestore}
              >
                {restoreBusy
                  ? "Restoring…"
                  : "Restore this backup now"}
              </button>
              {!nameMatches && confirmName.length > 0 && (
                <p className="text-xs text-faint">
                  The name must match exactly before the restore button
                  unlocks.
                </p>
              )}
            </div>
          )}

          {restored && (
            <div className="space-y-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3">
              <p className="text-sm font-medium text-emerald-300">
                Restore complete. A safety copy of your previous data was
                saved on the server as “{restored.snapshot}” — download it
                now and keep it; restoring it undoes this restore.
              </p>
              <div>
                <a
                  className={btnCls}
                  href={`/api/settings/backup/safety?name=${encodeURIComponent(restored.snapshot)}`}
                  download
                >
                  Download safety copy
                </a>
              </div>
              {restored.media && restored.media.written > 0 && (
                <p className="text-sm text-emerald-200/90">
                  {restored.media.written} item photo
                  {restored.media.written === 1 ? "" : "s"} restored from the
                  backup file.
                </p>
              )}
              <div className="grid gap-x-8 gap-y-1 sm:grid-cols-2 lg:grid-cols-3">
                {Object.entries(restored.result.sections)
                  .filter(
                    ([key]) =>
                      !retailFamily || !RETAIL_HIDDEN_SECTION_KEYS.has(key),
                  )
                  .filter(
                    ([, s]) => s.restored > 0 || s.removed > 0 || s.switchedOff > 0,
                  )
                  .map(([key, s]) => (
                    <div
                      key={key}
                      className="flex items-baseline justify-between gap-3 border-b border-emerald-500/15 py-1 text-sm"
                    >
                      <span className="text-emerald-200/80">
                        {SECTION_LABELS[key] ?? key}
                      </span>
                      <span className="tnum text-emerald-100">
                        {s.restored} restored
                        {s.removed > 0 ? ` · ${s.removed} removed` : ""}
                        {s.switchedOff > 0
                          ? ` · ${s.switchedOff} switched off`
                          : ""}
                      </span>
                    </div>
                  ))}
              </div>
              <p className="text-sm text-emerald-200/90">
                Staff: {restored.result.staffCreated} new account
                {restored.result.staffCreated === 1 ? "" : "s"} created
                (switched off — set their passwords in Settings → Staff) ·{" "}
                {restored.result.staffSkipped} already existed and were left
                unchanged.
                {restored.result.staffSkippedNoRole.length > 0 && (
                  <>
                    {" "}
                    Skipped (their role no longer exists):{" "}
                    {restored.result.staffSkippedNoRole.join(", ")}.
                  </>
                )}
                {(restored.result.employeeProfilesRestored ?? 0) > 0 && (
                  <>
                    {" "}
                    Salary profiles restored:{" "}
                    {restored.result.employeeProfilesRestored}
                    {restored.result.employeeProfilesSkipped
                      ? ` (${restored.result.employeeProfilesSkipped} skipped — no matching account)`
                      : ""}
                    .
                  </>
                )}
              </p>
              <p className="text-sm text-emerald-200/90">
                Your orders and sales history were not changed.
              </p>
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
