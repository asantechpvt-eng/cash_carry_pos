// Per-PC printer configuration (owner Dec 22, 2026: complete
// printer configuration in Settings).
//
// One plain-English settings object for THIS computer: which
// printer is the Bill / Label / A4 printer, paper width, font,
// logo, header/footer text, copies, auto cut, bottom feed,
// margins and line spacing. It is saved in localStorage on this
// PC only — the main computer and every counter keep their own,
// and sync never overwrites it (printer_settings is already
// excluded from offline sync for the same reason).
//
// The owner also saves shop-wide default printer NAMES on the
// server (Settings -> Printers, /api/settings/printers). A PC
// that has never saved its own settings starts from those
// names; once this PC saves, its own choice always wins here.
//
// Defaults are exactly the slip as it prints today: 80mm,
// Font A normal size, headings bold with a normal body, logo
// on at the normal size, one copy, auto cut on, a full bottom
// feed past the footer, 1.5mm side margins, normal line
// spacing, and no extra header/footer text.
//
// Pure and dependency-light (the retail-slip pattern): relative
// imports only, unit-tested with plain `node --test`.

export type PrinterFontWeight = "normal" | "bold";
export type PrinterFontSize = "small" | "normal" | "large";
export type PrinterLogoSize = "small" | "normal" | "large";
export type PrinterLineSpacing = "tight" | "normal" | "loose";
export type PrinterPaperWidthMm = 58 | 80;
/** Slip template: Classic = today's boxed slip, Premium = bold
 *  title band and boxed footer, Compact = small tight slip that
 *  uses less paper. Choosing one also applies its preset below;
 *  every control can still be changed afterwards. */
export type SlipTemplate = "classic" | "premium" | "compact";

export interface RetailPrinterSettings {
  /** Bill / slip printer name on this PC ("" = automatic). */
  billPrinter: string;
  /** Barcode label printer name on this PC ("" = not set). */
  labelPrinter: string;
  /** A4 / report printer name on this PC ("" = not set). */
  reportPrinter: string;
  paperWidthMm: PrinterPaperWidthMm;
  template: SlipTemplate;
  /** normal = headings bold, body normal (today's slip).
   *  bold = the whole slip bold. */
  fontWeight: PrinterFontWeight;
  /** small = Font B (more characters per line), normal = Font A
   *  (today's slip), large = Font A double height. */
  fontSize: PrinterFontSize;
  logo: boolean;
  logoSize: PrinterLogoSize;
  /** Extra line(s) printed under the shop header. "" = none. */
  headerText: string;
  /** Extra line(s) printed above "Powered by asanaipos.com".
   *  "" = the standard footer only. */
  footerText: string;
  /** Copies of every bill slip (1-5). A higher per-bill copy
   *  count chosen at the counter still wins. */
  copies: number;
  autoCut: boolean;
  /** Extra blank lines fed after the footer before the cut
   *  (0-10). 0 = the standard full feed that already clears
   *  the cutter / tear bar; add lines only if the footer still
   *  sits in the cutter on this printer. */
  bottomFeedLines: number;
  /** Blank lines before the slip text (0-10). With a logo the
   *  logo prints first, so this space sits under the logo. */
  topFeedLines: number;
  leftMarginMm: number;
  rightMarginMm: number;
  lineSpacing: PrinterLineSpacing;
}

export const DEFAULT_PRINTER_SETTINGS: RetailPrinterSettings = {
  billPrinter: "",
  labelPrinter: "",
  reportPrinter: "",
  paperWidthMm: 80,
  template: "classic",
  fontWeight: "normal",
  fontSize: "normal",
  logo: true,
  logoSize: "normal",
  headerText: "",
  footerText: "",
  copies: 1,
  autoCut: true,
  bottomFeedLines: 0,
  topFeedLines: 0,
  leftMarginMm: 1.5,
  rightMarginMm: 1.5,
  lineSpacing: "normal",
};

/** localStorage slot — this PC only, never synced. */
export const PRINTER_SETTINGS_STORAGE_KEY = "retail-printer-settings-v1";

const MAX_NAME = 200;
const MAX_TEXT = 240;

function clampNumber(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  step?: number,
): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.min(max, Math.max(min, n));
  return step ? Math.round(clamped / step) * step : clamped;
}

function cleanName(value: unknown): string {
  return typeof value === "string" ? value.trim().slice(0, MAX_NAME) : "";
}

function cleanText(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, MAX_TEXT);
}

function oneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

/** Any stored / typed value -> a complete, safe settings object.
 *  Unknown or out-of-range fields fall back to the defaults, so
 *  a damaged slot can never break printing. */
export function normalizePrinterSettings(
  raw: unknown,
): RetailPrinterSettings {
  const d = DEFAULT_PRINTER_SETTINGS;
  if (!raw || typeof raw !== "object") return { ...d };
  const r = raw as Record<string, unknown>;
  return {
    billPrinter: cleanName(r.billPrinter),
    labelPrinter: cleanName(r.labelPrinter),
    reportPrinter: cleanName(r.reportPrinter),
    paperWidthMm: r.paperWidthMm === 58 ? 58 : 80,
    template: oneOf(r.template, ["classic", "premium", "compact"], d.template),
    fontWeight: oneOf(r.fontWeight, ["normal", "bold"], d.fontWeight),
    fontSize: oneOf(r.fontSize, ["small", "normal", "large"], d.fontSize),
    logo: typeof r.logo === "boolean" ? r.logo : d.logo,
    logoSize: oneOf(r.logoSize, ["small", "normal", "large"], d.logoSize),
    headerText: cleanText(r.headerText),
    footerText: cleanText(r.footerText),
    copies: Math.round(clampNumber(r.copies, d.copies, 1, 5)),
    autoCut: typeof r.autoCut === "boolean" ? r.autoCut : d.autoCut,
    bottomFeedLines: Math.round(
      clampNumber(r.bottomFeedLines, d.bottomFeedLines, 0, 10),
    ),
    topFeedLines: Math.round(clampNumber(r.topFeedLines, d.topFeedLines, 0, 10)),
    leftMarginMm: clampNumber(r.leftMarginMm, d.leftMarginMm, 0, 8, 0.5),
    rightMarginMm: clampNumber(r.rightMarginMm, d.rightMarginMm, 0, 8, 0.5),
    lineSpacing: oneOf(
      r.lineSpacing,
      ["tight", "normal", "loose"],
      d.lineSpacing,
    ),
  };
}

/** Shop-wide default printer names saved by the owner. */
export interface PrinterNameDefaults {
  bill?: string | null;
  label?: string | null;
  report?: string | null;
}

/** The settings this PC prints with: this PC's saved settings
 *  when it has any; otherwise the defaults with the owner's
 *  shop-wide printer names filled in. A saved PC is NEVER
 *  overwritten by the shop defaults or by sync. */
export function resolvePrinterSettings(
  local: RetailPrinterSettings | null,
  defaults?: PrinterNameDefaults | null,
): RetailPrinterSettings {
  if (local) return normalizePrinterSettings(local);
  return normalizePrinterSettings({
    ...DEFAULT_PRINTER_SETTINGS,
    billPrinter: defaults?.bill ?? "",
    labelPrinter: defaults?.label ?? "",
    reportPrinter: defaults?.report ?? "",
  });
}

function storage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

/** This PC's saved settings, or null when this PC has never
 *  saved any (the shop defaults then apply). Never throws. */
export function readLocalPrinterSettings(): RetailPrinterSettings | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(PRINTER_SETTINGS_STORAGE_KEY);
    if (!raw) return null;
    return normalizePrinterSettings(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** Save on this PC only. Returns the normalized settings. */
export function writeLocalPrinterSettings(
  settings: RetailPrinterSettings,
): RetailPrinterSettings {
  const normalized = normalizePrinterSettings(settings);
  const store = storage();
  if (store) {
    try {
      store.setItem(PRINTER_SETTINGS_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // A full/blocked storage must never break the screen; the
      // settings simply apply for this session's prints via the
      // caller's state.
    }
  }
  return normalized;
}

/** Forget this PC's settings — back to the shop defaults. */
export function clearLocalPrinterSettings(): void {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(PRINTER_SETTINGS_STORAGE_KEY);
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------------------
// Paper geometry — one place decides how settings become dots /
// characters, so the text slip, the HTML slip and the Settings
// preview can never disagree.
// ---------------------------------------------------------------------------

/** Printable dots across the paper (203 dpi thermal head). */
export function printableDots(paperWidthMm: PrinterPaperWidthMm): number {
  return paperWidthMm === 58 ? 384 : 576;
}

/** Character cell width in dots: Font A 12, Font B 9. Large is
 *  Font A double height, so the width stays Font A's. */
export function charWidthDots(fontSize: PrinterFontSize): number {
  return fontSize === "small" ? 9 : 12;
}

export function marginDots(marginMm: number): number {
  return Math.round(clampNumber(marginMm, 1.5, 0, 8, 0.5) * 8);
}

/** Characters that fit on one line with these settings.
 *  Defaults: 80mm Font A, 12-dot margins -> 46 (today's slip);
 *  58mm -> 30. Wider margins or a bigger font shrink the grid
 *  instead of cutting the right edge. */
export function charsPerLine(settings: RetailPrinterSettings): number {
  const s = normalizePrinterSettings(settings);
  const usable =
    printableDots(s.paperWidthMm) -
    marginDots(s.leftMarginMm) -
    marginDots(s.rightMarginMm);
  return Math.max(24, Math.floor(usable / charWidthDots(s.fontSize)));
}

/** ESC 3 line-spacing value in dots. Normal = 28 (today). */
export function lineSpacingDots(spacing: PrinterLineSpacing): number {
  return spacing === "tight" ? 24 : spacing === "loose" ? 36 : 28;
}

/** Logo print width in dots for the HTML slip / preview.
 *  Normal = 160px on 80mm (today); 58mm scales down. */
export function logoWidthPx(settings: RetailPrinterSettings): number {
  const s = normalizePrinterSettings(settings);
  const base = s.paperWidthMm === 58 ? 112 : 160;
  return s.logoSize === "small"
    ? Math.round(base * 0.7)
    : s.logoSize === "large"
      ? Math.round(base * 1.35)
      : base;
}

/** Copies to print for one bill: the Settings copies, raised by
 *  a higher per-bill count chosen at the counter. */
export function effectiveCopies(
  settings: RetailPrinterSettings,
  perBillCopies?: number | null,
): number {
  const s = normalizePrinterSettings(settings);
  const perBill = Math.round(clampNumber(perBillCopies ?? 1, 1, 1, 5));
  return Math.max(s.copies, perBill);
}

/** May this user open Printers and set THIS PC's printer?
 *  Owner always; anyone the owner ticked "Printer settings"
 *  for in Users (counter logins hold it by default, so a
 *  counter can set its own printer; untick to lock it).
 *  Saving the shop-wide default names stays owner-only. */
export function canEditPrinterSettings(
  role: string | null | undefined,
  permissions: ReadonlySet<string> | readonly string[] | null | undefined,
): boolean {
  if (role === "owner") return true;
  if (!permissions) return false;
  return Array.isArray(permissions)
    ? permissions.includes("printer_settings")
    : (permissions as ReadonlySet<string>).has("printer_settings");
}

/** The preset a template applies when it is chosen. Printer
 *  names, paper width, copies, cut and header/footer text are
 *  never touched by a template change. */
export function applySlipTemplate(
  settings: RetailPrinterSettings,
  template: SlipTemplate,
): RetailPrinterSettings {
  const s = normalizePrinterSettings(settings);
  if (template === "premium") {
    return normalizePrinterSettings({
      ...s, template, fontWeight: "bold", fontSize: "normal",
      logo: true, logoSize: "large", lineSpacing: "normal",
      topFeedLines: 0, bottomFeedLines: 1,
      leftMarginMm: 1.5, rightMarginMm: 1.5,
    });
  }
  if (template === "compact") {
    return normalizePrinterSettings({
      ...s, template, fontWeight: "normal", fontSize: "small",
      logoSize: "small", lineSpacing: "tight",
      topFeedLines: 0, bottomFeedLines: 0,
      leftMarginMm: 1, rightMarginMm: 1,
    });
  }
  return normalizePrinterSettings({
    ...s, template, fontWeight: "normal", fontSize: "normal",
    logo: true, logoSize: "normal", lineSpacing: "normal",
    topFeedLines: 0, bottomFeedLines: 0,
    leftMarginMm: 1.5, rightMarginMm: 1.5,
  });
}
