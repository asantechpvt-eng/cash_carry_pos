"use client";

// Printers — per-PC printer configuration (owner
// Dec 22, 2026). EK HI JAGAH (owner Dec 24, 2026): ye card
// sirf sidebar ki Printers page (/retail/printers) par hai.
// Bill / Label / A4 printer select from this PC's own printer
// list, printer service status, paper width, copies and auto
// cut — with a live slip preview beside the controls.
//
// ONE STANDARD SLIP (owner Dec 25, 2026: "slip templates
// khatam karo... ek professional tareeqa jis mein slip
// hamesha perfect nikle"): there are NO templates and NO
// design settings any more. Every bill prints the same fixed
// Classic slip (lib/retail-printer-settings.ts
// FIXED_SLIP_DESIGN) from every PC, counter and the offline
// app, so a saved setting can never spoil a print again.
// This page only chooses printers and machine facts (paper
// width, copies, auto cut) plus the branch name/address/
// phone that print on the slip.
//
// Saved on THIS PC only (localStorage): the main computer and
// every counter keep their own printers, and sync never
// overwrites them. The owner additionally saves shop-wide
// default printer NAMES on the server; a PC that has never
// saved its own settings starts from those names.

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  asanPrintPrinters,
  clearAsanPrintCache,
  isAsanPrintRunning,
} from "@/lib/asanprint-client";
import { qzAvailable } from "@/lib/qz-client";
import {
  sampleReceiptData,
  sendPrinterTestPrint,
  type PrinterTestKind,
} from "@/lib/retail-direct-print";
import {
  DEFAULT_PRINTER_SETTINGS,
  clearLocalPrinterSettings,
  fontWeightPresetValue,
  normalizePrinterSettings,
  readLocalPrinterSettings,
  resolvePrinterSettings,
  writeLocalPrinterSettings,
  type PrinterFontFamily,
  type PrinterFontWeight,
  type PrinterNameDefaults,
  type RetailPrinterSettings,
} from "@/lib/retail-printer-settings";

const FONT_FAMILY_OPTIONS: { key: PrinterFontFamily; label: string }[] = [
  { key: "sans", label: "Sans (standard)" },
  { key: "modern", label: "Modern" },
  { key: "clean", label: "Clean" },
  { key: "narrow", label: "Narrow" },
  { key: "geometric", label: "Geometric" },
  { key: "rounded", label: "Rounded" },
  { key: "serif", label: "Serif" },
  { key: "classic-serif", label: "Classic serif" },
  { key: "slab", label: "Slab" },
  { key: "mono", label: "Mono" },
  { key: "typewriter", label: "Typewriter" },
];

const FONT_WEIGHT_OPTIONS: { key: PrinterFontWeight; label: string }[] = [
  { key: "light", label: "Light" },
  { key: "normal", label: "Normal" },
  { key: "medium", label: "Medium" },
  { key: "semibold", label: "Semi-bold" },
  { key: "bold", label: "Bold" },
  { key: "extrabold", label: "Extra bold" },
];
import { retailReceiptHtml } from "@/lib/retail-slip-html";
import {
  ErrorBox,
  Field,
  btnCls,
  btnGhostCls,
  inputCls,
  selectCls,
} from "../../components/ui";
type PrinterRoleKey = "billPrinter" | "labelPrinter" | "reportPrinter";

const ROLES: {
  key: PrinterRoleKey;
  label: string;
  hint: string;
  emptyLabel: string;
}[] = [
  {
    key: "billPrinter",
    label: "Bill printer",
    hint: "Thermal slip printer at this counter. Paid bills print here directly, no dialog.",
    emptyLabel: "Automatic — find the slip printer on this PC",
  },
  {
    key: "labelPrinter",
    label: "Label printer",
    hint: "Barcode label printer. Barcode labels and stickers print here directly.",
    emptyLabel: "Not set",
  },
  {
    key: "reportPrinter",
    label: "A4 / Report printer",
    hint: "Office printer for report sheets. Report Print goes here directly.",
    emptyLabel: "Not set",
  },
];

/** Number input that keeps the typed draft (owner Dec 22:
 *  "margin minus mein deni ho to de sakun"). A controlled
 *  type=number value snapped back to the old number the
 *  moment "-" was typed (Number("-") is NaN -> default), so
 *  a minus margin could never be typed. The draft text stays
 *  while typing ("-", "-2", "-2."), valid numbers commit at
 *  once for the live preview, and blur shows the saved value. */
function NumberDraftField({
  label, value, min, max, step, onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onCommit: (n: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      type="text"
      inputMode="decimal"
      step={step}
      value={draft ?? String(value)}
      onFocus={(e) => { setDraft(String(value)); e.target.select(); }}
      onChange={(e) => {
        const text = e.target.value;
        if (!/^-?\d*(\.\d*)?$/.test(text)) return;
        setDraft(text);
        const n = Number(text);
        if (text !== "" && text !== "-" && text !== "." && text !== "-." && Number.isFinite(n)) {
          onCommit(Math.min(max, Math.max(min, n)));
        }
      }}
      onBlur={() => setDraft(null)}
      className={inputCls}
      aria-label={label}
    />
  );
}

export default function PrintersCard() {
  const [loaded, setLoaded] = useState(false);
  const [settings, setSettings] = useState<RetailPrinterSettings>(
    DEFAULT_PRINTER_SETTINGS,
  );
  const [serverNames, setServerNames] = useState<PrinterNameDefaults>({});
  const [isOwner, setIsOwner] = useState(false);
  const [shopName, setShopName] = useState<string | null>(null);
  const [hasLocal, setHasLocal] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asanPrint, setAsanPrint] = useState<boolean | null>(null);
  const [qz, setQz] = useState<boolean | null>(null);
  const [pcPrinters, setPcPrinters] = useState<string[] | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [popupOpen, setPopupOpen] = useState(false);
  // Branch name/address/phone printed on the slip — editable
  // right here in the slip popup (owner Dec 22, 2026: "yaha
  // setting do"). Save writes the branch record, so the slip,
  // preview and every print path update together. Owner only;
  // a counter login sees the values read-only.
  const [branch, setBranch] = useState<{
    id: string;
    name: string;
    address: string;
    phone: string;
  } | null>(null);
  const [branchDirty, setBranchDirty] = useState(false);

  const checkStatus = useCallback(async () => {
    clearAsanPrintCache();
    const [running, printers, qzUp] = await Promise.all([
      isAsanPrintRunning().catch(() => false),
      asanPrintPrinters().catch(() => null),
      qzAvailable().catch(() => false),
    ]);
    setAsanPrint(running);
    setPcPrinters(printers);
    setQz(qzUp);
  }, []);

  useEffect(() => {
    (async () => {
      const local = readLocalPrinterSettings();
      setHasLocal(local !== null);
      let defaults: PrinterNameDefaults = {};
      try {
        const res = await fetch("/api/settings/printers");
        if (res.ok) {
          const data = (await res.json()) as {
            printers?: {
              invoice_printer?: string | null;
              label_printer?: string | null;
              report_printer?: string | null;
            };
          };
          defaults = {
            bill: data.printers?.invoice_printer ?? null,
            label: data.printers?.label_printer ?? null,
            report: data.printers?.report_printer ?? null,
          };
          setServerNames(defaults);
        }
      } catch {
        // Shop defaults are optional; this PC's settings stand.
      }
      try {
        const meRes = await fetch("/api/me");
        if (meRes.ok) {
          const me = (await meRes.json()) as {
            role?: string | null;
            tenant?: { name?: string | null } | null;
          };
          setIsOwner(me.role === "owner");
          setShopName(me.tenant?.name ?? null);
        }
      } catch {
        // Role only decides the shop-default save; local save works.
      }
      try {
        const [meRes2, brRes] = await Promise.all([
          fetch("/api/me"),
          fetch("/api/branches"),
        ]);
        const me2 = meRes2.ok
          ? ((await meRes2.json()) as { branchId?: string | null; user?: { branch_id?: string | null } })
          : null;
        if (brRes.ok) {
          const data = (await brRes.json()) as {
            branches?: { id: string; name: string; address: string | null; phone: string | null; is_active: boolean }[];
          };
          const list = data.branches ?? [];
          const mine =
            list.find((b) => b.id === (me2?.branchId ?? me2?.user?.branch_id)) ??
            list.find((b) => b.is_active) ??
            list[0];
          if (mine) {
            setBranch({
              id: mine.id,
              name: mine.name ?? "",
              address: mine.address ?? "",
              phone: mine.phone ?? "",
            });
          }
        }
      } catch {
        // Branch fields are optional; sample values stay in preview.
      }
      setSettings(resolvePrinterSettings(local, defaults));
      setLoaded(true);
      void checkStatus();
    })();
  }, [checkStatus]);

  useEffect(() => {
    if (!popupOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPopupOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [popupOpen]);

  const update = (patch: Partial<RetailPrinterSettings>) => {
    setSettings((prev) => normalizePrinterSettings({ ...prev, ...patch }));
    setDirty(true);
    setNotice(null);
  };

  const previewHtml = useMemo(
    () =>
      retailReceiptHtml(sampleReceiptData(shopName, branch), {
        bill: false,
        printBalance: true,
        settings,
      }),
    [settings, shopName, branch],
  );

  async function onSave() {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const saved = writeLocalPrinterSettings(settings);
      setSettings(saved);
      setHasLocal(true);
      setDirty(false);
      if (isOwner && branch && branchDirty) {
        const brRes = await fetch(`/api/branches/${branch.id}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: branch.name.trim(),
            address: branch.address.trim(),
            phone: branch.phone.trim(),
          }),
        });
        const brData = (await brRes.json().catch(() => ({}))) as { error?: string };
        if (!brRes.ok) {
          throw new Error(brData.error ?? "Branch name, address and phone could not be saved.");
        }
        setBranchDirty(false);
      }
      if (isOwner) {
        const res = await fetch("/api/settings/printers", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            invoicePrinter: saved.billPrinter,
            labelPrinter: saved.labelPrinter,
            reportPrinter: saved.reportPrinter,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        if (!res.ok) {
          throw new Error(
            data.error ??
              "Saved on this PC, but the shop default printer names could not be saved.",
          );
        }
        setServerNames({
          bill: saved.billPrinter || null,
          label: saved.labelPrinter || null,
          report: saved.reportPrinter || null,
        });
        setNotice(
          "Printer settings saved. Every PC prints the same standard slip; these printer names are the shop defaults for PCs that have not set their own.",
        );
      } else {
        setNotice(
          "Printer settings saved on this PC only. Other counters keep their own printer settings.",
        );
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "The printer settings could not be saved.",
      );
    } finally {
      setBusy(false);
    }
  }

  function onResetThisPc() {
    clearLocalPrinterSettings();
    setHasLocal(false);
    setDirty(false);
    setSettings(resolvePrinterSettings(null, serverNames));
    setNotice(
      "This PC is back to the shop default printers and the standard slip design. Press Save to keep your own settings on this PC again.",
    );
  }

  async function onTest(
    roleLabel: string,
    printer: string,
    kind: PrinterTestKind = "full",
  ) {
    setError(null);
    setNotice(null);
    const target =
      printer.trim() ||
      (pcPrinters && pcPrinters.length === 1 ? pcPrinters[0] : "");
    if (!target) {
      setError(
        `Select the ${roleLabel.toLowerCase()} from this PC's printer list first, then test.`,
      );
      return;
    }
    setTesting(`${roleLabel}-${kind}`);
    try {
      const { outcome, reason } = await sendPrinterTestPrint({
        printer: target,
        roleLabel,
        shopName,
        branch,
        kind,
        settings,
      });
      if (outcome === "sent") {
        setNotice(`Test print sent to ${target}. Check the printer.`);
      } else if (outcome === "not-connected") {
        setError(
          "Printer service is not answering on this PC. Close and reopen this POS app on this PC — the printer service starts inside the app — then test again.",
        );
      } else {
        setError(
          reason ??
            `Test print failed for ${target}. Check the printer is on, has paper, and the name matches Windows exactly.`,
        );
      }
      void checkStatus();
    } finally {
      setTesting(null);
    }
  }

  const statusLine = (name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return "Not set on this PC.";
    if (pcPrinters && pcPrinters.length > 0) {
      return pcPrinters.includes(trimmed)
        ? "Found on this PC."
        : "Not found on this PC — select the correct name from the list.";
    }
    return asanPrint
      ? "Printer service is running inside this app on this PC."
      : "Printer service is not answering on this PC — close and reopen this POS app.";
  };

  const printerField = (role: (typeof ROLES)[number]) => {
    const value = settings[role.key];
    if (pcPrinters && pcPrinters.length > 0) {
      const options = pcPrinters.includes(value) || !value
        ? pcPrinters
        : [value, ...pcPrinters];
      return (
        <select
          value={value}
          onChange={(e) => update({ [role.key]: e.target.value } as Partial<RetailPrinterSettings>)}
          className={selectCls}
          aria-label={role.label}
        >
          <option value="">{role.emptyLabel}</option>
          {options.map((name) => (
            <option key={name} value={name}>
              {name}
              {name === value && !pcPrinters.includes(name)
                ? " (saved, not found on this PC)"
                : ""}
            </option>
          ))}
        </select>
      );
    }
    return (
      <input
        value={value}
        onChange={(e) => update({ [role.key]: e.target.value } as Partial<RetailPrinterSettings>)}
        className={inputCls}
        placeholder="Printer name exactly as Windows shows it"
        aria-label={role.label}
      />
    );
  };

  const body = !loaded ? (
    <p className="text-sm text-muted">Loading printer settings…</p>
  ) : (
    <div className="space-y-5">
      <p className="text-sm leading-relaxed text-muted">
        These settings are for <strong className="text-ink2">this PC only</strong> —
        the main computer and every counter keep their own printers, and sync
        never changes them. The slip itself is one standard design everywhere —
        there are no templates to choose, so it always prints the same clean slip.
        {isOwner
          ? " Saving also stores the printer names as the shop defaults for a PC that has not set its own."
          : " Shop default printer names are set by the owner."}
        {hasLocal
          ? " This PC has its own saved settings."
          : " This PC is using the shop defaults until you save here."}
      </p>
      <p
        role="status"
        className={`rounded-xl border px-3.5 py-2.5 text-sm shadow-sm ${
          asanPrint
            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
            : "border-amber-500/30 bg-amber-500/10 text-amber-300"
        }`}
      >
        {asanPrint === null
          ? "Checking the printer service inside this app…"
          : asanPrint
            ? `Printer service is running inside this app on this PC${pcPrinters && pcPrinters.length > 0 ? ` — printers found: ${pcPrinters.join(", ")}` : ""}.${qz ? " QZ Tray is also available." : ""}`
            : "Printer service is not answering on this PC. Close and reopen this POS app on this PC — it starts inside the app — then press Check this PC again."}
      </p>

      <div className="grid gap-5 lg:grid-cols-3">
        {ROLES.map((role) => (
          <div key={role.key} className="space-y-2">
            <Field label={role.label} hint={role.hint}>
              {printerField(role)}
            </Field>
            <p className="text-xs text-muted">{statusLine(settings[role.key])}</p>
            <button
              type="button"
              className={btnGhostCls}
              disabled={testing !== null}
              onClick={() => void onTest(role.label, settings[role.key])}
            >
              {testing === `${role.label}-full`
                ? "Sending test…"
                : `Test ${role.label.toLowerCase()}`}
            </button>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-inset/50 px-3.5 py-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-ink2">Slip &amp; printer settings</p>
          <p className="text-sm font-semibold text-ink">
            Standard slip — one fixed design
          </p>
          <p className="text-xs text-muted">
            Every bill prints the same clean boxed slip with the shop logo —
            on this PC, every counter and the offline app. There are no
            templates or design settings to change. Here you only set the
            paper width, copies, auto cut and the branch details printed
            on the slip, with a live slip preview.
          </p>
        </div>
        <button
          type="button"
          className={btnCls}
          onClick={() => setPopupOpen(true)}
        >
          Open slip settings
        </button>
      </div>

      {notice && (
        <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={btnCls}
          disabled={busy}
          onClick={() => void onSave()}
        >
          {busy ? "Saving…" : dirty ? "Save printer settings *" : "Save printer settings"}
        </button>
        <button type="button" className={btnGhostCls} onClick={() => void checkStatus()}>
          Check this PC again
        </button>
        <button type="button" className={btnGhostCls} onClick={onResetThisPc}>
          Reset this PC to shop defaults
        </button>
      </div>
    </div>
  );

  const numberField = (
    label: string,
    hint: string,
    value: number,
    patch: (n: number) => Partial<RetailPrinterSettings>,
    min: number,
    max: number,
    step: number,
  ) => (
    <Field label={label} hint={hint}>
      <NumberDraftField
        label={label}
        value={value}
        min={min}
        max={max}
        step={step}
        onCommit={(n) => update(patch(n))}
      />
    </Field>
  );

  const popup = popupOpen && (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3"
      role="dialog"
      aria-modal="true"
      aria-label="Slip and printer settings"
      onClick={() => setPopupOpen(false)}
    >
      <div
        className="flex max-h-[94vh] w-[min(1180px,97vw)] flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3.5">
          <div>
            <h2 className="text-base font-semibold text-ink">
              Slip &amp; printer settings
            </h2>
            <p className="text-xs text-muted">
              One standard slip design — it always prints the same clean
              slip. Paper, font, headings, copies, cutting and branch
              details are set here.
            </p>
          </div>
          <button
            type="button"
            className={btnGhostCls}
            onClick={() => setPopupOpen(false)}
            aria-label="Close slip settings"
          >
            Close
          </button>
        </div>

        <div className="grid min-h-0 flex-1 gap-0 lg:grid-cols-[minmax(0,1fr)_430px]">
          <div className="min-h-0 space-y-6 overflow-y-auto px-5 py-4">
            <section>
              <h3 className="mb-2 text-sm font-semibold text-ink">Paper</h3>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Paper width" hint="80mm is the standard counter slip. Choose 58mm only for a small 58mm printer.">
                  <select
                    value={settings.paperWidthMm}
                    onChange={(e) =>
                      update({ paperWidthMm: e.target.value === "58" ? 58 : 80 })
                    }
                    className={selectCls}
                    aria-label="Paper width"
                  >
                    <option value={80}>80mm (standard)</option>
                    <option value={58}>58mm (small)</option>
                  </select>
                </Field>
              </div>
              <p className="mt-1.5 text-xs text-muted">
                The slip design itself is fixed: standard spacing, logo
                on — the same layout on every bill, so it always prints
                clean. Only the font and margins can be adjusted below.
              </p>
            </section>

            <section>
              <h3 className="mb-2 text-sm font-semibold text-ink">Slip font</h3>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Font family" hint="The letter style of the whole slip. The layout never changes, only the letters.">
                  <select
                    value={settings.fontFamily}
                    onChange={(e) =>
                      update({ fontFamily: e.target.value as PrinterFontFamily })
                    }
                    className={selectCls}
                    aria-label="Slip font family"
                  >
                    {FONT_FAMILY_OPTIONS.map((o) => (
                      <option key={o.key} value={o.key}>{o.label}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Font weight" hint="How dark the slip text prints. Normal is the standard slip.">
                  <select
                    value={settings.fontWeight}
                    onChange={(e) => {
                      const w = e.target.value as PrinterFontWeight;
                      update({ fontWeight: w, fontWeightValue: fontWeightPresetValue(w) });
                    }}
                    className={selectCls}
                    aria-label="Slip font weight"
                  >
                    {FONT_WEIGHT_OPTIONS.map((o) => (
                      <option key={o.key} value={o.key}>{o.label}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Headings" hint="Bold makes the shop name, title and column headings stand out. Normal prints them like the rest of the slip.">
                  <select
                    value={settings.headingsBold ? "bold" : "normal"}
                    onChange={(e) =>
                      update({ headingsBold: e.target.value === "bold" })
                    }
                    className={selectCls}
                    aria-label="Slip headings style"
                  >
                    <option value="bold">Bold</option>
                    <option value="normal">Normal</option>
                  </select>
                </Field>
              </div>
            </section>

            <section>
              <h3 className="mb-2 text-sm font-semibold text-ink">Slip margins</h3>
              <div className="grid gap-4 sm:grid-cols-2">
                {numberField(
                  "Top margin (mm)",
                  "Blank space before the slip starts. 0 starts the slip right away.",
                  settings.topMarginMm,
                  (n) => ({ topMarginMm: n }),
                  0, 30, 0.5,
                )}
                {numberField(
                  "Bottom margin (mm)",
                  "Extra blank space after the footer, before the cut. 0 is the standard slip.",
                  settings.bottomMarginMm,
                  (n) => ({ bottomMarginMm: n }),
                  0, 30, 0.5,
                )}
                {numberField(
                  "Left margin (mm)",
                  "Blank space on the left edge of the slip. A minus value widens the slip.",
                  settings.leftMarginMm,
                  (n) => ({ leftMarginMm: n }),
                  -6, 10, 0.5,
                )}
                {numberField(
                  "Right margin (mm)",
                  "Blank space on the right edge of the slip. A minus value widens the slip.",
                  settings.rightMarginMm,
                  (n) => ({ rightMarginMm: n }),
                  -6, 10, 0.5,
                )}
              </div>
            </section>

            <section>
              <h3 className="mb-2 text-sm font-semibold text-ink">Branch, address &amp; phone</h3>
              <div className="grid gap-4">
                {branch ? (
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Branch name" hint="Printed under the logo on every slip.">
                      <input value={branch.name} maxLength={120} disabled={!isOwner} aria-label="Branch name" className={inputCls}
                        onChange={(e) => { setBranch({ ...branch, name: e.target.value }); setBranchDirty(true); setDirty(true); }} />
                    </Field>
                    <Field label="Phone" hint="Printed under the address. Type both numbers here if needed.">
                      <input value={branch.phone} maxLength={120} disabled={!isOwner} aria-label="Branch phone" className={inputCls} placeholder="e.g. 0321 8852041, 0301 4862590"
                        onChange={(e) => { setBranch({ ...branch, phone: e.target.value }); setBranchDirty(true); setDirty(true); }} />
                    </Field>
                    <Field label="Address" hint="Printed under the branch name on every slip.">
                      <input value={branch.address} maxLength={500} disabled={!isOwner} aria-label="Branch address" className={inputCls}
                        onChange={(e) => { setBranch({ ...branch, address: e.target.value }); setBranchDirty(true); setDirty(true); }} />
                    </Field>
                    {!isOwner && (
                      <p className="text-xs text-muted">Only the owner can change branch name, address and phone.</p>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-muted">Branch details could not be loaded.</p>
                )}
              </div>
            </section>

            <section>
              <h3 className="mb-2 text-sm font-semibold text-ink">Copies &amp; cutting</h3>
              <div className="grid gap-4 sm:grid-cols-2">
                {numberField(
                  "Copies of every bill",
                  "How many slips print for each bill on this PC. A higher copy count chosen on a bill still prints.",
                  settings.copies,
                  (n) => ({ copies: n }),
                  1, 5, 1,
                )}
                <label className="flex items-start gap-2 text-sm text-ink2">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={settings.autoCut}
                    onChange={(e) => update({ autoCut: e.target.checked })}
                  />
                  <span>
                    Auto cut after printing
                    <span className="block text-xs text-muted">
                      Off leaves the slip attached for tearing by hand.
                    </span>
                  </span>
                </label>
              </div>
            </section>

            <section>
              <h3 className="mb-2 text-sm font-semibold text-ink">Test prints</h3>
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    ["normal", "Test normal text"],
                    ["bold", "Test bold text"],
                    ["logo", "Test logo"],
                    ["full", "Test full slip"],
                    ["sections", "Test smooth feed"],
                  ] as [PrinterTestKind, string][]
                ).map(([kind, label]) => (
                  <button
                    key={kind}
                    type="button"
                    className={btnGhostCls}
                    disabled={testing !== null}
                    onClick={() =>
                      void onTest("Bill printer", settings.billPrinter, kind)
                    }
                  >
                    {testing === `Bill printer-${kind}` ? "Sending…" : label}
                  </button>
                ))}
              </div>
              <p className="mt-1.5 text-xs text-muted">
                Test prints use the same standard slip as a real bill.
              </p>
            </section>
          </div>

          <div className="flex min-h-0 flex-col border-t border-line bg-inset/40 px-4 py-4 lg:border-l lg:border-t-0">
            <p className="mb-2 text-sm font-semibold text-ink">Live slip preview</p>
            <div className="min-h-0 flex-1 overflow-y-auto rounded-xl border border-line bg-white p-2">
              <iframe
                title="Live slip preview"
                srcDoc={previewHtml}
                scrolling="no"
                style={{ height: 640 }}
                className="mx-auto block w-[384px] max-w-full border-0 bg-white transition-[height] duration-150"
              />
            </div>
            <p className="mt-2 text-xs text-muted">
              Sample slip only — your real bills print with their own items and
              figures. Bottom space and auto cut apply on the printer itself.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3.5">
          <button
            type="button"
            className={btnCls}
            disabled={busy}
            onClick={() => void onSave()}
          >
            {busy ? "Saving…" : dirty ? "Save settings *" : "Save settings"}
          </button>
          <button
            type="button"
            className={btnGhostCls}
            disabled={testing !== null}
            onClick={() => void onTest("Bill printer", settings.billPrinter, "full")}
          >
            Test full slip
          </button>
          <span className="flex-1" />
          <button
            type="button"
            className={btnGhostCls}
            onClick={() => setPopupOpen(false)}
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <div className="rounded-2xl border border-line bg-panel p-5 shadow-sm">
        {body}
      </div>
      {popup}
    </>
  );
}
