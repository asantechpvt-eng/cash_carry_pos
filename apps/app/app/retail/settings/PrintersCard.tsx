"use client";

// Printers — complete per-PC printer configuration (owner
// Dec 22, 2026). Bill / Label / A4 printer select from this
// PC's own printer list, printer service status, and a
// "Slip design & space settings" popup: template
// (10 professional templates), paper width, font size and
// weight, logo on/off and size, top/bottom/left/right space,
// header/footer text, copies and auto cut — with a live slip
// preview beside the controls.
//
// Saved on THIS PC only (localStorage): the main computer and
// every counter keep their own printer and slip design, and
// sync never overwrites them. The owner additionally saves
// shop-wide default printer NAMES on the server; a PC that has
// never saved its own settings starts from those names.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  asanPrintPrinters,
  clearAsanPrintCache,
  isAsanPrintRunning,
} from "@/lib/asanprint-client";
import { qzAvailable } from "@/lib/qz-client";
import {
  sampleReceiptData,
  clearShopSlipDesignCache,
  sendPrinterTestPrint,
  type PrinterTestKind,
} from "@/lib/retail-direct-print";
import {
  DEFAULT_PRINTER_SETTINGS,
  MAX_HEADER_LINES,
  SLIP_TEMPLATES,
  addHeaderLineDraft,
  applySlipTemplate,
  moveHeaderLineDraft,
  clearLocalPrinterSettings,
  normalizePrinterSettings,
  readLocalPrinterSettings,
  resolvePrinterSettings,
  slipDesignOf,
  withShopSlipDesign,
  writeLocalPrinterSettings,
  type PrinterNameDefaults,
  type RetailPrinterSettings,
  type SlipTemplate,
} from "@/lib/retail-printer-settings";
import { retailReceiptHtml } from "@/lib/retail-slip-html";
import {
  ErrorBox,
  Field,
  btnCls,
  btnGhostCls,
  inputCls,
  selectCls,
} from "../../components/ui";
import { SettingsCard } from "./SettingsCard";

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

const TEMPLATES = SLIP_TEMPLATES;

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

export default function PrintersCard({
  inSettings = true,
}: {
  /** True inside System Configuration (owner), false on the
   *  standalone Printers page a counter login opens. */
  inSettings?: boolean;
}) {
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
  // Header lines being edited. The draft keeps a new EMPTY line
  // (and typed spaces) on screen; settings.headerLines is the
  // cleaned copy used for preview/save, where empties drop out.
  // Without the draft, "+ Add header line" added "" and the
  // normalize filter removed it at once — the button looked dead.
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
  const [headerDraft, setHeaderDraft] = useState<string[] | null>(null);
  const headerInputRefs = useRef<(HTMLInputElement | null)[]>([]);
  const [focusHeaderLine, setFocusHeaderLine] = useState<number | null>(null);
  const headerLines = headerDraft ?? settings.headerLines;

  useEffect(() => {
    if (focusHeaderLine === null) return;
    headerInputRefs.current[focusHeaderLine]?.focus();
    setFocusHeaderLine(null);
  }, [focusHeaderLine, headerLines.length]);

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
      let shopDesign: unknown = null;
      try {
        const res = await fetch("/api/settings/printers");
        if (res.ok) {
          const data = (await res.json()) as {
            printers?: {
              invoice_printer?: string | null;
              label_printer?: string | null;
              report_printer?: string | null;
            };
            slipDesign?: unknown;
          };
          shopDesign = data.slipDesign ?? null;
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
      setSettings(withShopSlipDesign(resolvePrinterSettings(local, defaults), shopDesign));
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

  const setHeaderLines = (next: string[]) => {
    setHeaderDraft(next);
    update({ headerLines: next });
  };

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
            // Shop-wide design: the selected template prints the
            // same from every PC, counter and the offline app.
            slipDesign: slipDesignOf(saved),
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
        clearShopSlipDesignCache();
        setServerNames({
          bill: saved.billPrinter || null,
          label: saved.labelPrinter || null,
          report: saved.reportPrinter || null,
        });
        setNotice(
          "Printer settings saved. The slip design now applies on every PC, counter and the offline app; printer names are shop defaults for PCs that have not set their own.",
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
    setHeaderDraft(null);
    clearLocalPrinterSettings();
    setHasLocal(false);
    setDirty(false);
    setSettings(resolvePrinterSettings(null, serverNames));
    setNotice(
      "This PC is back to the shop default printers and the standard slip design. Press Save to keep your own settings on this PC again.",
    );
  }

  function onResetDesign() {
    setHeaderDraft(null);
    update({
      ...DEFAULT_PRINTER_SETTINGS,
      billPrinter: settings.billPrinter,
      labelPrinter: settings.labelPrinter,
      reportPrinter: settings.reportPrinter,
    });
    setNotice("Slip design is back to the standard design. Press Save to keep it.");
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
        the main computer and every counter keep their own printer and slip
        design, and sync never changes them.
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
          <p className="text-sm font-medium text-ink2">Slip design &amp; space</p>
          <p className="text-xs text-muted">
            Template, paper width, font, logo, top/bottom/left/right space,
            header/footer text, copies and auto cut — with a live slip preview.
            Now: {settings.template}, {settings.paperWidthMm}mm,{" "}
            {settings.fontSize} {settings.fontWeight} ({settings.fontWeightValue}) font, logo{" "}
            {settings.logo ? settings.logoSize : "off"}, {settings.copies}{" "}
            {settings.copies === 1 ? "copy" : "copies"}, auto cut{" "}
            {settings.autoCut ? "on" : "off"}.
          </p>
        </div>
        <button
          type="button"
          className={btnCls}
          onClick={() => setPopupOpen(true)}
        >
          Open slip design settings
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
      aria-label="Slip design and space settings"
      onClick={() => setPopupOpen(false)}
    >
      <div
        className="flex max-h-[94vh] w-[min(1180px,97vw)] flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3.5">
          <div>
            <h2 className="text-base font-semibold text-ink">
              Slip design &amp; space settings
            </h2>
            <p className="text-xs text-muted">
              This PC only. The preview updates live as you change a setting.
            </p>
          </div>
          <button
            type="button"
            className={btnGhostCls}
            onClick={() => setPopupOpen(false)}
            aria-label="Close slip design settings"
          >
            Close
          </button>
        </div>

        <div className="grid min-h-0 flex-1 gap-0 lg:grid-cols-[minmax(0,1fr)_430px]">
          <div className="min-h-0 space-y-6 overflow-y-auto px-5 py-4">
            <section>
              <h3 className="mb-2 text-sm font-semibold text-ink">Slip template</h3>
              <div className="grid gap-2 sm:grid-cols-3">
                {TEMPLATES.map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    aria-pressed={settings.template === t.key}
                    onClick={() => {
                      setDirty(true);
                      setNotice(null);
                      setSettings((prev) => applySlipTemplate(prev, t.key));
                    }}
                    className={`rounded-xl border px-3 py-2.5 text-left transition ${
                      settings.template === t.key
                        ? "border-emerald-500/60 bg-emerald-500/10"
                        : "border-line bg-inset/50 hover:border-line2"
                    }`}
                  >
                    <span className="block text-sm font-semibold text-ink2">{t.label}</span>
                    <span className="mt-0.5 block text-xs text-muted">{t.hint}</span>
                  </button>
                ))}
              </div>
              <p className="mt-1.5 text-xs text-muted">
                Choosing a template sets the font, logo and space below — you
                can still change every setting after that.
              </p>
            </section>

            <section>
              <h3 className="mb-2 text-sm font-semibold text-ink">Paper &amp; font</h3>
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
                {numberField("Font size (type your own)", "Type any size 8 to 20. 13 is the standard slip. The printer uses the closest size it can print.", settings.fontSizePt, (n) => ({ fontSizePt: n }), 8, 20, 0.5)}
                <Field label="Font family" hint="Letter style on the slip preview and A4. The thermal printer uses its closest built-in font.">
                  <select value={settings.fontFamily} onChange={(e) => update({ fontFamily: e.target.value as RetailPrinterSettings["fontFamily"] })} className={selectCls} aria-label="Font family">
                    <option value="sans">Standard Sans</option>
                    <option value="modern">Modern</option>
                    <option value="clean">Clean</option>
                    <option value="narrow">Narrow</option>
                    <option value="geometric">Geometric</option>
                    <option value="rounded">Rounded</option>
                    <option value="serif">Serif</option>
                    <option value="classic-serif">Classic Serif</option>
                    <option value="slab">Slab</option>
                    <option value="mono">Mono</option>
                    <option value="typewriter">Typewriter</option>
                  </select>
                </Field>
                <Field label="Font weight preset" hint="Quick choice — or type your own exact weight below.">
                  <select value={settings.fontWeight} onChange={(e) => update({ fontWeight: e.target.value as RetailPrinterSettings["fontWeight"], fontWeightValue: e.target.value === "light" ? 300 : e.target.value === "medium" ? 500 : e.target.value === "semibold" ? 600 : e.target.value === "bold" ? 700 : e.target.value === "extrabold" ? 800 : 400 })} className={selectCls} aria-label="Font weight preset">
                    <option value="light">Light (300)</option>
                    <option value="normal">Normal (400, headings bold)</option>
                    <option value="medium">Medium (500)</option>
                    <option value="semibold">Semi-bold (600)</option>
                    <option value="bold">Bold (700, whole slip)</option>
                    <option value="extrabold">Extra bold (800)</option>
                  </select>
                </Field>
                {numberField("Font weight (type your own)", "Type any weight 100 to 900. 400 is normal, 700 is bold. Preview and A4 use the exact weight; POS-80 prints bold from 600.", settings.fontWeightValue, (n) => ({ fontWeightValue: n }), 100, 900, 10)}
                {numberField("Line spacing (type your own)", "Space between lines. 1.45 is standard — smaller is tighter, bigger is more open.", settings.lineSpacingValue, (n) => ({ lineSpacingValue: n }), 1, 2.2, 0.05)}
              </div>
            </section>

            <section>
              <h3 className="mb-2 text-sm font-semibold text-ink">Logo</h3>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="flex items-start gap-2 text-sm text-ink2">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={settings.logo}
                    onChange={(e) => update({ logo: e.target.checked })}
                  />
                  <span>
                    Print logo on the slip
                    <span className="block text-xs text-muted">
                      Off prints the shop name instead of the logo.
                    </span>
                  </span>
                </label>
                {numberField("Logo width (mm, type your own)", "Make the logo smaller or bigger. 20mm is standard.", settings.logoWidthMm, (n) => ({ logoWidthMm: n }), 10, 70, 1)}
              </div>
            </section>

            <section>
              <h3 className="mb-2 text-sm font-semibold text-ink">Space (margins)</h3>
              <div className="grid gap-4 sm:grid-cols-2">
                {numberField(
                  "Top space (blank lines)",
                  "Blank lines before the slip text. Minus gives less space, as much minus as you want. With a logo, this space sits under the logo.",
                  settings.topFeedLines,
                  (n) => ({ topFeedLines: n }),
                  -9999, 9999, 1,
                )}
                {numberField(
                  "Bottom space (blank lines)",
                  "Extra blank lines after the footer. Minus gives less space, as much minus as you want. 0 already feeds the footer fully past the cutter.",
                  settings.bottomFeedLines,
                  (n) => ({ bottomFeedLines: n }),
                  -9999, 9999, 1,
                )}
                {numberField(
                  "Left margin (mm)",
                  "Space on the left edge. Minus widens the slip, plus narrows it.",
                  settings.leftMarginMm,
                  (n) => ({ leftMarginMm: n }),
                  -6, 10, 0.5,
                )}
                {numberField(
                  "Right margin (mm)",
                  "Space on the right edge. Minus widens the slip, plus narrows it.",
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
                <div className="space-y-2">
                  <p className="text-sm font-medium text-ink2">Extra lines in this section</p>
                  <p className="text-xs text-muted">Add more lines under Branch, address and phone — for example another phone, timing or offer. Add, remove, move up/down, and set them separate, two columns or inline below.</p>
                  {headerLines.map((line, i) => (
                    <div key={i} className="flex items-center gap-1.5">
                      <input value={line} maxLength={80} aria-label={`Header line ${i + 1}`} className={inputCls}
                        ref={(el) => { headerInputRefs.current[i] = el; }}
                        placeholder="Type the header line"
                        onChange={(e) => { const next=[...headerLines]; next[i]=e.target.value; setHeaderLines(next); }} />
                      <button type="button" className={btnGhostCls} aria-label="Move line up" disabled={i===0}
                        onClick={() => setHeaderLines(moveHeaderLineDraft(headerLines, i, -1))}>↑</button>
                      <button type="button" className={btnGhostCls} aria-label="Move line down" disabled={i===headerLines.length-1}
                        onClick={() => setHeaderLines(moveHeaderLineDraft(headerLines, i, 1))}>↓</button>
                      <button type="button" className={btnGhostCls} aria-label="Remove line"
                        onClick={() => setHeaderLines(headerLines.filter((_,x)=>x!==i))}>Remove</button>
                    </div>
                  ))}
                  {headerLines.length < MAX_HEADER_LINES && (
                    <button type="button" className={btnGhostCls} onClick={() => { setHeaderLines(addHeaderLineDraft(headerLines)); setFocusHeaderLine(headerLines.length); }}>+ Add header line</button>
                  )}
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Header lines layout" hint="Separate lines, two columns side by side, or all inline on one line.">
                      <select value={settings.headerLayout} onChange={(e) => update({ headerLayout: e.target.value as RetailPrinterSettings["headerLayout"] })} className={selectCls} aria-label="Header lines layout">
                        <option value="one">Separate lines</option>
                        <option value="two">Two columns</option>
                        <option value="inline">Inline (same line)</option>
                      </select>
                    </Field>
                    <Field label="Header lines alignment" hint="Left, centre or right.">
                      <select value={settings.headerAlign} onChange={(e) => update({ headerAlign: e.target.value as RetailPrinterSettings["headerAlign"] })} className={selectCls} aria-label="Header lines alignment">
                        <option value="left">Left</option>
                        <option value="center">Centre</option>
                        <option value="right">Right</option>
                      </select>
                    </Field>
                  </div>
                </div>
                <Field label="Footer text" hint="Extra line printed above the Powered by line at the bottom. Leave empty for the standard footer only.">
                  <textarea
                    value={settings.footerText}
                    onChange={(e) => update({ footerText: e.target.value })}
                    className={inputCls}
                    rows={2}
                    maxLength={240}
                    placeholder="e.g. Thank you for shopping with us"
                    aria-label="Footer text"
                  />
                </Field>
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
                Test prints use the settings on this screen, even before saving.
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
                style={{ height: Math.max(220, 640 + Math.max(-210, Math.min(50, settings.bottomFeedLines)) * 2) }}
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
          <button type="button" className={btnGhostCls} onClick={onResetDesign}>
            Reset to default design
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

  if (!inSettings) {
    return (
      <>
        <div className="rounded-2xl border border-line bg-panel p-5 shadow-sm">
          {body}
        </div>
        {popup}
      </>
    );
  }
  return (
    <>
      <SettingsCard
        id="printers"
        title="Printers"
        summary="Bill, label and A4 printers, slip design and test prints — this PC"
      >
        {body}
      </SettingsCard>
      {popup}
    </>
  );
}
