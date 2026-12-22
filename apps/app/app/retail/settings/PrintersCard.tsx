"use client";

// Printers — complete per-PC printer configuration (owner
// Dec 22, 2026). Bill / Label / A4 printer select from this
// PC's own printer list, printer service status, and a
// "Slip design & space settings" popup: template
// (Classic / Premium / Compact), paper width, font size and
// weight, logo on/off and size, top/bottom/left/right space,
// header/footer text, copies and auto cut — with a live slip
// preview beside the controls.
//
// Saved on THIS PC only (localStorage): the main computer and
// every counter keep their own printer and slip design, and
// sync never overwrites them. The owner additionally saves
// shop-wide default printer NAMES on the server; a PC that has
// never saved its own settings starts from those names.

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
  applySlipTemplate,
  clearLocalPrinterSettings,
  normalizePrinterSettings,
  readLocalPrinterSettings,
  resolvePrinterSettings,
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

const TEMPLATES: { key: SlipTemplate; label: string; hint: string }[] = [
  {
    key: "classic",
    label: "Classic",
    hint: "Today's boxed slip, normal font, logo on.",
  },
  {
    key: "premium",
    label: "Premium",
    hint: "Bold slip, bigger logo, strong title band.",
  },
  {
    key: "compact",
    label: "Compact",
    hint: "Small tight slip — uses less paper.",
  },
];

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
      retailReceiptHtml(sampleReceiptData(shopName), {
        bill: false,
        printBalance: true,
        settings,
      }),
    [settings, shopName],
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
          "Printer settings saved on this PC. The printer names are also saved as the shop defaults for PCs that have not set their own.",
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

  function onResetDesign() {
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
            {settings.fontSize} {settings.fontWeight} font, logo{" "}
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
      <input
        type="number"
        inputMode="decimal"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => update(patch(Number(e.target.value)))}
        className={inputCls}
        aria-label={label}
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
                <Field label="Font size" hint="Small fits more on each line. Large prints taller letters.">
                  <select
                    value={settings.fontSize}
                    onChange={(e) =>
                      update({
                        fontSize: e.target.value as RetailPrinterSettings["fontSize"],
                      })
                    }
                    className={selectCls}
                    aria-label="Font size"
                  >
                    <option value="small">Small</option>
                    <option value="normal">Normal</option>
                    <option value="large">Large</option>
                  </select>
                </Field>
                <Field label="Font weight" hint="Normal keeps headings bold and the bill lines normal, like the standard slip. Bold makes the whole slip bold.">
                  <select
                    value={settings.fontWeight}
                    onChange={(e) =>
                      update({
                        fontWeight:
                          e.target.value as RetailPrinterSettings["fontWeight"],
                      })
                    }
                    className={selectCls}
                    aria-label="Font weight"
                  >
                    <option value="normal">Normal (headings bold)</option>
                    <option value="bold">Bold (whole slip)</option>
                  </select>
                </Field>
                <Field label="Line spacing" hint="Space between slip lines.">
                  <select
                    value={settings.lineSpacing}
                    onChange={(e) =>
                      update({
                        lineSpacing:
                          e.target.value as RetailPrinterSettings["lineSpacing"],
                      })
                    }
                    className={selectCls}
                    aria-label="Line spacing"
                  >
                    <option value="tight">Tight</option>
                    <option value="normal">Normal</option>
                    <option value="loose">Loose</option>
                  </select>
                </Field>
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
                <Field label="Logo size" hint="Size of the logo at the top of the slip.">
                  <select
                    value={settings.logoSize}
                    disabled={!settings.logo}
                    onChange={(e) =>
                      update({
                        logoSize: e.target.value as RetailPrinterSettings["logoSize"],
                      })
                    }
                    className={selectCls}
                    aria-label="Logo size"
                  >
                    <option value="small">Small</option>
                    <option value="normal">Normal</option>
                    <option value="large">Large</option>
                  </select>
                </Field>
              </div>
            </section>

            <section>
              <h3 className="mb-2 text-sm font-semibold text-ink">Space (margins)</h3>
              <div className="grid gap-4 sm:grid-cols-2">
                {numberField(
                  "Top space (blank lines)",
                  "Blank lines before the slip text. With a logo, this space sits under the logo.",
                  settings.topFeedLines,
                  (n) => ({ topFeedLines: n }),
                  0, 10, 1,
                )}
                {numberField(
                  "Bottom space (blank lines)",
                  "Extra blank lines after the footer. 0 already feeds the footer fully past the cutter — add lines only if the footer still sits in the cutter.",
                  settings.bottomFeedLines,
                  (n) => ({ bottomFeedLines: n }),
                  0, 10, 1,
                )}
                {numberField(
                  "Left margin (mm)",
                  "Space on the left edge of the paper.",
                  settings.leftMarginMm,
                  (n) => ({ leftMarginMm: n }),
                  0, 8, 0.5,
                )}
                {numberField(
                  "Right margin (mm)",
                  "Space on the right edge, so amounts never cut off.",
                  settings.rightMarginMm,
                  (n) => ({ rightMarginMm: n }),
                  0, 8, 0.5,
                )}
              </div>
            </section>

            <section>
              <h3 className="mb-2 text-sm font-semibold text-ink">Header &amp; footer text</h3>
              <div className="grid gap-4">
                <Field label="Header text" hint="Extra line printed under the shop header, for example a branch offer. Leave empty for none.">
                  <textarea
                    value={settings.headerText}
                    onChange={(e) => update({ headerText: e.target.value })}
                    className={inputCls}
                    rows={2}
                    maxLength={240}
                    placeholder="e.g. Home delivery available"
                    aria-label="Header text"
                  />
                </Field>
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
                className="mx-auto block h-[640px] w-[384px] max-w-full border-0 bg-white"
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
