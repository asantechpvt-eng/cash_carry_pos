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

export type PrinterFontWeight = "light" | "normal" | "medium" | "semibold" | "bold" | "extrabold";
export type PrinterFontFamily =
  | "sans" | "modern" | "clean" | "narrow" | "geometric" | "rounded"
  | "serif" | "classic-serif" | "slab" | "mono" | "typewriter";
export type HeaderLayout = "one" | "two" | "inline";
export type HeaderAlign = "left" | "center" | "right";
export type PrinterFontSize = "small" | "normal" | "large";
export type PrinterLogoSize = "small" | "normal" | "large";
export type PrinterLineSpacing = "tight" | "normal" | "loose";
export type PrinterPaperWidthMm = 58 | 80;
/** Slip template: Classic = today's boxed slip, Premium = bold
 *  title band and boxed footer, Compact = small tight slip that
 *  uses less paper. Choosing one also applies its preset below;
 *  every control can still be changed afterwards. */
export type SlipTemplate =
  | "classic" | "premium" | "compact" | "modern" | "minimal"
  | "boxed" | "elegant" | "bold" | "narrow" | "ledger";
export const SLIP_TEMPLATES: { key: SlipTemplate; label: string; hint: string }[] = [
  { key: "classic", label: "Classic", hint: "Boxed slip, normal font, logo on." },
  { key: "premium", label: "Premium", hint: "Bold slip, bigger logo, strong title." },
  { key: "compact", label: "Compact", hint: "Small tight slip, less paper." },
  { key: "modern", label: "Modern", hint: "Clean modern font, open spacing." },
  { key: "minimal", label: "Minimal", hint: "Light simple slip, no logo." },
  { key: "boxed", label: "Boxed", hint: "Strong boxes around every section." },
  { key: "elegant", label: "Elegant", hint: "Serif font, refined spacing." },
  { key: "bold", label: "Bold", hint: "Extra bold, easy to read." },
  { key: "narrow", label: "Narrow", hint: "Narrow font, more text per line." },
  { key: "ledger", label: "Ledger", hint: "Mono khata style, ruled lines." },
];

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
  /** Manual font weight typed by owner (100-900). Preview/A4 use
   *  this exact CSS weight; POS-80 maps >=600 to its bold mode. */
  fontWeightValue: number;
  fontFamily: PrinterFontFamily;
  /** Headings bold or normal (owner Dec 25, 2026: "headings
   *  agar bold na karni hon slip mein to normal font ka option
   *  ho"). true = headings print bold (the standard slip);
   *  false = headings print at the body font weight. One of the
   *  few owner-adjustable slip fields — see FIXED_SLIP_DESIGN. */
  headingsBold: boolean;
  /** Manual font size typed by owner (8-20). POS-80 maps it to
   *  Font B / Font A / double-height as close as hardware allows. */
  fontSizePt: number;
  /** small = Font B (more characters per line), normal = Font A
   *  (today's slip), large = Font A double height. */
  fontSize: PrinterFontSize;
  logo: boolean;
  logoSize: PrinterLogoSize;
  /** Manual logo width in mm (10-70). */
  logoWidthMm: number;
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
   *  (minus = less space, no practical limit). Owner Dec 23: bottom space 5 theek hai — default 5.
   *  Minus = kam space, plus = zyada, koi limit nahi. */
  bottomFeedLines: number;
  /** Blank lines before the slip text (minus = less space, no practical limit). With a logo the
   *  logo prints first, so this space sits under the logo. */
  topFeedLines: number;
  leftMarginMm: number;
  rightMarginMm: number;
  /** Blank space before the slip starts, in mm (owner
   *  Dec 25, 2026: "top, left, right, bottom chaaron margins
   *  set karne ke options"). 0 = the slip starts right away,
   *  as the fixed design does. One of the owner-adjustable
   *  slip fields — see FIXED_SLIP_DESIGN. */
  topMarginMm: number;
  /** Extra blank space after the footer, before the cut, in
   *  mm — on top of the standard bottom feed that clears the
   *  cutter (owner Dec 25, 2026: chaaron margins). 0 = the
   *  standard slip exactly. Owner-adjustable, see above. */
  bottomMarginMm: number;
  lineSpacing: PrinterLineSpacing;
  /** Manual line spacing typed by owner (1.0-2.2). */
  lineSpacingValue: number;
  /** Extra header lines under Branch/address/phone. */
  headerLines: string[];
  headerLayout: HeaderLayout;
  headerAlign: HeaderAlign;
}

export const DEFAULT_PRINTER_SETTINGS: RetailPrinterSettings = {
  billPrinter: "",
  labelPrinter: "",
  reportPrinter: "",
  paperWidthMm: 80,
  template: "classic",
  fontWeight: "normal",
  fontWeightValue: 400,
  fontFamily: "typewriter",
  headingsBold: true,
  fontSizePt: 13,
  fontSize: "normal",
  logo: true,
  logoSize: "normal",
  logoWidthMm: 20,
  headerText: "",
  footerText: "",
  copies: 1,
  autoCut: true,
  bottomFeedLines: 5,
  topFeedLines: 0,
  leftMarginMm: 1.5,
  rightMarginMm: 1.5,
  topMarginMm: 0,
  bottomMarginMm: 0,
  lineSpacing: "normal",
  lineSpacingValue: 1.5,
  headerLines: [],
  headerLayout: "one",
  headerAlign: "center",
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
  if (!step) return clamped;
  // Round the stepped result too: 1.45 must stay "1.45", never
  // 1.4500000000000002 in the owner's field (Dec 22 photo).
  return Math.round((Math.round(clamped / step) * step) * 1000) / 1000;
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

export function fontWeightName(value: number): PrinterFontWeight {
  return value <= 300 ? "light" : value <= 450 ? "normal" : value <= 550 ? "medium"
    : value <= 650 ? "semibold" : value <= 750 ? "bold" : "extrabold";
}
export function fontWeightPresetValue(w: PrinterFontWeight): number {
  return w === "light" ? 300 : w === "medium" ? 500 : w === "semibold" ? 600
    : w === "bold" ? 700 : w === "extrabold" ? 800 : 400;
}

/** THE ONE SLIP DESIGN (owner Dec 25, 2026: "slip templates
 *  khatam karo... ek professional tareeqa jis mein slip hamesha
 *  perfect nikle"). The template system is GONE: there is exactly
 *  one slip — the Classic boxed ACC-style slip — and every design
 *  field is pinned to this verified profile in
 *  normalizePrinterSettings, no matter what any PC, counter or
 *  server has saved. Font A normal, spacing 1.5 (= ESC 3 30 dots,
 *  the old software's clean pitch), 1.5mm margins, logo on at
 *  20mm, bottom feed 5, no extra header/footer lines. A saved
 *  template, spacing or logo size can never reach the printer
 *  again, so the slip cannot come out doubled, overlapped or
 *  stretched by a setting. Only machine facts stay per-PC:
 *  printer names, paper width (58/80), copies and auto cut.
 *  OWNER-ADJUSTABLE exceptions (Dec 25, 2026, later the same
 *  day): the FONT WEIGHT and whether
 *  HEADINGS print bold or normal — the owner asked for these
 *  by name ("font weight bhi",
 *  "headings ke liye bold normal choose karne ka option").
 *  They change only which face / how dark the letters are —
 *  never the layout, pitch or width — so they cannot bring
 *  back the overlap/double faults. The FOUR SLIP MARGINS
 *  (top, left, right, bottom — owner Dec 25, 2026: "chaaron
 *  margins set karne ke options slip settings mein hon,
 *  fixed design waisa hi rahe, sirf margins adjustable hon")
 *  are adjustable the same way: they move the fixed layout
 *  on the paper, never the layout itself, its pitch or its
 *  columns. normalizePrinterSettings preserves exactly these
 *  (validated + clamped) and pins everything else. */
export const FIXED_SLIP_DESIGN: SlipDesign = {
  paperWidthMm: 80,
  template: "classic",
  fontWeight: "normal",
  fontWeightValue: 400,
  // (Owner Dec 30, 2026) The slip face is the old software's
  // heavy-looking REGULAR family (Courier New — uniform thick
  // strokes at normal weight). Bold is NOT used: bold jams
  // the slip (Dec 26: bold se slip atakti hai). Only the
  // family changed — the design, layout and every other field
  // stay exactly the fixed design.
  // (Owner Jan 2, 2027) This family is now PINNED in
  // normalizePrinterSettings: a family saved on a PC earlier
  // (a thin serif on the shop PC) no longer overrides it.
  fontFamily: "typewriter",
  headingsBold: true,
  fontSizePt: 13,
  fontSize: "normal",
  logo: true,
  logoSize: "normal",
  logoWidthMm: 20,
  headerText: "",
  footerText: "",
  bottomFeedLines: 5,
  topFeedLines: 0,
  leftMarginMm: 1.5,
  rightMarginMm: 1.5,
  topMarginMm: 0,
  bottomMarginMm: 0,
  lineSpacing: "normal",
  lineSpacingValue: 1.5,
  headerLines: [],
  headerLayout: "one",
  headerAlign: "center",
};

/** Any stored / typed value -> a complete, safe settings object.
 *  Unknown or out-of-range fields fall back to the defaults, so
 *  a damaged slot can never break printing. Design fields are
 *  pinned to the one fixed slip design (FIXED_SLIP_DESIGN) —
 *  saved templates/spacings are ignored on purpose (owner
 *  Dec 25, 2026: templates khatam). Font weight, headings
 *  bold/normal and the four slip margins survive, because the
 *  owner asked for those options by name the same day. The
 *  FONT FAMILY exception ended Jan 2, 2027 (owner, Invoice 175
 *  paper photo: "font family abe b ni thkk" — a serif family
 *  saved on the shop PC in December kept overriding the fixed
 *  face, and its thin strokes printed pale and broken): the
 *  family is now pinned to the fixed design's old-slip face
 *  like every other design field, so no saved setting can
 *  bring a thin family back. */
export function normalizePrinterSettings(
  raw: unknown,
): RetailPrinterSettings {
  const d = DEFAULT_PRINTER_SETTINGS;
  if (!raw || typeof raw !== "object") return { ...d };
  const r = raw as Record<string, unknown>;
  const parsed: RetailPrinterSettings = {
    billPrinter: cleanName(r.billPrinter),
    labelPrinter: cleanName(r.labelPrinter),
    reportPrinter: cleanName(r.reportPrinter),
    paperWidthMm: r.paperWidthMm === 58 ? 58 : 80,
    template: oneOf(r.template, SLIP_TEMPLATES.map((t) => t.key), d.template),
    fontWeight: fontWeightName(clampNumber(r.fontWeightValue, fontWeightPresetValue(oneOf(r.fontWeight, ["light", "normal", "medium", "semibold", "bold", "extrabold"], d.fontWeight)), 100, 900, 10)),
    fontWeightValue: clampNumber(r.fontWeightValue, fontWeightPresetValue(oneOf(r.fontWeight, ["light", "normal", "medium", "semibold", "bold", "extrabold"], d.fontWeight)), 100, 900, 10),
    fontFamily: oneOf(r.fontFamily, ["sans", "modern", "clean", "narrow", "geometric", "rounded", "serif", "classic-serif", "slab", "mono", "typewriter"], d.fontFamily),
    headingsBold: typeof r.headingsBold === "boolean" ? r.headingsBold : d.headingsBold,
    fontSizePt: clampNumber(r.fontSizePt, r.fontSize === "small" ? 11 : r.fontSize === "large" ? 16 : 13, 8, 20, 0.5),
    fontSize: (() => { const pt = clampNumber(r.fontSizePt, r.fontSize === "small" ? 11 : r.fontSize === "large" ? 16 : 13, 8, 20, 0.5); return pt <= 11 ? "small" : pt >= 15 ? "large" : "normal"; })(),
    logo: typeof r.logo === "boolean" ? r.logo : d.logo,
    logoSize: oneOf(r.logoSize, ["small", "normal", "large"], d.logoSize),
    logoWidthMm: clampNumber(r.logoWidthMm, r.logoSize === "small" ? 14 : r.logoSize === "large" ? 27 : 20, 10, 70, 1),
    headerText: (Array.isArray(r.headerLines) ? r.headerLines.map((x) => typeof x === "string" ? x.trim().slice(0, 80) : "").filter(Boolean).slice(0, 8).join("\n") : cleanText(r.headerText)),
    footerText: cleanText(r.footerText),
    copies: Math.round(clampNumber(r.copies, d.copies, 1, 5)),
    autoCut: typeof r.autoCut === "boolean" ? r.autoCut : d.autoCut,
    bottomFeedLines: Math.round(
      clampNumber(r.bottomFeedLines, d.bottomFeedLines, -9999, 9999),
    ),
    topFeedLines: Math.round(clampNumber(r.topFeedLines, d.topFeedLines, -9999, 9999)),
    leftMarginMm: clampNumber(r.leftMarginMm, d.leftMarginMm, -6, 10, 0.5),
    rightMarginMm: clampNumber(r.rightMarginMm, d.rightMarginMm, -6, 10, 0.5),
    topMarginMm: clampNumber(r.topMarginMm, d.topMarginMm, 0, 30, 0.5),
    bottomMarginMm: clampNumber(r.bottomMarginMm, d.bottomMarginMm, 0, 30, 0.5),
    lineSpacing: (() => { const v = clampNumber(r.lineSpacingValue, r.lineSpacing === "tight" ? 1.25 : r.lineSpacing === "loose" ? 1.7 : 1.45, 1, 2.2, 0.05); return v <= 1.32 ? "tight" : v >= 1.6 ? "loose" : "normal"; })(),
    lineSpacingValue: clampNumber(r.lineSpacingValue, r.lineSpacing === "tight" ? 1.25 : r.lineSpacing === "loose" ? 1.7 : 1.45, 1, 2.2, 0.05),
    headerLines: (Array.isArray(r.headerLines) ? r.headerLines : cleanText(r.headerText).split("\n"))
      .map((x) => typeof x === "string" ? x.trim().slice(0, 80) : "")
      .filter(Boolean).slice(0, 8),
    headerLayout: oneOf(r.headerLayout, ["one", "two", "inline"], d.headerLayout),
    headerAlign: oneOf(r.headerAlign, ["left", "center", "right"], d.headerAlign),
  };
  // One fixed slip design (owner Dec 25, 2026): every design
  // field is pinned to FIXED_SLIP_DESIGN. Paper width stays
  // this PC's own (58mm is a hardware fact, not a design).
  // The owner-adjustable exceptions (font weight, headings
  // bold/normal, and the four slip margins — owner Dec 25,
  // 2026) keep this PC's validated choice. Font family is
  // NOT an exception any more (owner Jan 2, 2027 — see the
  // note above): fixedDesign's old-slip face always wins.
  const { paperWidthMm: _fixedPaper, ...fixedDesign } = FIXED_SLIP_DESIGN;
  return {
    ...parsed,
    ...fixedDesign,
    fontWeight: parsed.fontWeight,
    fontWeightValue: parsed.fontWeightValue,
    headingsBold: parsed.headingsBold,
    leftMarginMm: parsed.leftMarginMm,
    rightMarginMm: parsed.rightMarginMm,
    topMarginMm: parsed.topMarginMm,
    bottomMarginMm: parsed.bottomMarginMm,
  };
}

/** Extra header lines while EDITING (owner Dec 22, 2026: the
 *  "+ Add header line" button looked dead). The draft keeps the
 *  new EMPTY line and typed spaces so the input stays on screen;
 *  normalizePrinterSettings drops empties only for preview/save. */
export const MAX_HEADER_LINES = 8;

export function addHeaderLineDraft(lines: string[]): string[] {
  return lines.length >= MAX_HEADER_LINES ? lines : [...lines, ""];
}

export function moveHeaderLineDraft(
  lines: string[],
  index: number,
  dir: -1 | 1,
): string[] {
  const next = [...lines];
  const target = index + dir;
  if (target < 0 || target >= next.length) return next;
  [next[index], next[target]] = [next[target], next[index]];
  return next;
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
 *  overwritten by the shop defaults or by sync — a name this PC
 *  actually chose always wins. But a name this PC never set
 *  (empty) falls back to the shop default (owner Dec 25, 2026:
 *  live par Bill printer "Not configured" aa raha tha jab ke
 *  server par POS-80 save tha — is PC ke puranay local save mein
 *  billPrinter khaali tha aur wohi khaali value server ke naam
 *  ko rok rahi thi, print bhi ruk gaya). */
export function resolvePrinterSettings(
  local: RetailPrinterSettings | null,
  defaults?: PrinterNameDefaults | null,
): RetailPrinterSettings {
  if (local) {
    const own = normalizePrinterSettings(local);
    return normalizePrinterSettings({
      ...own,
      billPrinter: own.billPrinter || defaults?.bill || "",
      labelPrinter: own.labelPrinter || defaults?.label || "",
      reportPrinter: own.reportPrinter || defaults?.report || "",
    });
  }
  return normalizePrinterSettings({
    ...DEFAULT_PRINTER_SETTINGS,
    billPrinter: defaults?.bill ?? "",
    labelPrinter: defaults?.label ?? "",
    reportPrinter: defaults?.report ?? "",
  });
}

/** The bill printer this PC will ACTUALLY use when no name is
 *  configured anywhere (owner Dec 25, 2026: Counter 2 par Ready
 *  Printer "Not configured" dikha jab ke printer laga hua tha
 *  aur slip ka print path khud real printer chun leta hai): the
 *  embedded printer service auto-picks a real printer for every
 *  slip — a thermal-looking name first (POS / 80 / thermal /
 *  receipt), else the first real printer. Virtual file-saving
 *  printers never win. The Ready Printer panel shows this pick
 *  as "(auto)" instead of the misleading "Not configured".
 *  Mirrors pickRealPrinter in offline/printer.mjs. */
export function pickAutoBillPrinter(
  names: readonly string[] | null | undefined,
): string | null {
  const real = (names ?? []).filter(
    (n) => typeof n === "string" && n.trim() && !/print to pdf|microsoft xps|xps document|onenote|send to onenote|\bfax\b|pdfcreator|cutepdf|dopdf|adobe pdf|foxit.*pdf|pdf24|bullzip|primopdf|nitro pdf/i.test(n),
  );
  if (!real.length) return null;
  return real.find((n) => /pos|80|thermal|receipt|slip/i.test(n)) ?? real[0];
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
  return Math.round(clampNumber(marginMm, 1.5, -6, 10, 0.5) * 8);
}

/** Feed dots for a top/bottom slip margin (owner Dec 25,
 *  2026: chaaron margins). 203 dpi = 8 dots per mm; the
 *  margin is clamped to its settings range (0–30mm) first,
 *  so the result is 0–240 dots — always inside one ESC J
 *  feed byte and one raster blank band. */
export function marginFeedDots(marginMm: number): number {
  return Math.round(clampNumber(marginMm, 0, 0, 30, 0.5) * 8);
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
export function lineSpacingDots(spacing: PrinterLineSpacing | number): number {
  if (typeof spacing === "number") return Math.round(Math.min(48, Math.max(20, spacing * 32 - 18.4)));
  return spacing === "tight" ? 24 : spacing === "loose" ? 36 : 28;
}

/** The ESC 3 spacing a slip may actually print with: kabhi bhi
 *  akshar ki unchai se kam nahi (owner Dec 24 doosri slip
 *  audit). Font A ka glyph 24 dots uncha hai — us se kam pitch
 *  par har line agli par charhti hai (overlap). Narrow preset
 *  (Font A + 1.3 = 23 dots) aur haath se likhi 1.0–1.3 spacing
 *  Font A par yehi karti thi. Floor: Font A 26 (glyph + saans),
 *  Font B (small) 20 (glyph 17), large 54 (NET AMOUNT
 *  double-height 48 + saans — poori slip ki spacing global
 *  hoti hai). Default 1.45 = 28 dots bilkul nahi badalta;
 *  floor sirf un settings ko rokta hai jo overlap pakka
 *  karti hain. Dono text builders yehi use karte hain. */
export function effectiveLineSpacingDots(
  settings: RetailPrinterSettings,
): number {
  const s = normalizePrinterSettings(settings);
  const raw = lineSpacingDots(s.lineSpacingValue);
  if (s.fontSize === "large") return Math.max(54, raw);
  if (s.fontSize === "small") return Math.max(20, raw);
  return Math.max(26, raw);
}
export function fontWeightCss(w: PrinterFontWeight | number): number {
  return typeof w === "number" ? clampNumber(w, 400, 100, 900, 10) : fontWeightPresetValue(w);
}

/** The CSS weight a slip HEADING prints at (owner Dec 25,
 *  2026: headings bold ya normal choose karne ka option).
 *  Headings bold (default) = at least 700, or the body weight
 *  when the owner picked a heavier body. Headings normal =
 *  exactly the body font weight, so a heading reads like any
 *  other line. */
export function headingWeightCss(settings: RetailPrinterSettings): number {
  const s = normalizePrinterSettings(settings);
  return s.headingsBold ? Math.max(700, s.fontWeightValue) : s.fontWeightValue;
}
export function fontFamilyCss(f: PrinterFontFamily): string {
  switch (f) {
    case "modern": return "'Segoe UI', Inter, Roboto, Arial, sans-serif";
    case "clean": return "Verdana, Tahoma, Arial, sans-serif";
    case "narrow": return "'Arial Narrow', 'Liberation Sans Narrow', Arial, sans-serif";
    case "geometric": return "Futura, 'Century Gothic', 'Trebuchet MS', Arial, sans-serif";
    case "rounded": return "'Trebuchet MS', 'Segoe UI', Arial, sans-serif";
    case "serif": return "Georgia, 'Times New Roman', serif";
    case "classic-serif": return "'Times New Roman', Times, serif";
    case "slab": return "Rockwell, 'Courier New', Georgia, serif";
    case "mono": return "'Consolas', 'Courier New', monospace";
    case "typewriter": return "'Courier New', Courier, monospace";
    default: return "Arial, Helvetica, sans-serif";
  }
}

/** Logo print width in dots for the HTML slip / preview.
 *  Normal = 160px on 80mm (today); 58mm scales down. */
export function logoWidthPx(settings: RetailPrinterSettings): number {
  const s = normalizePrinterSettings(settings);
  return Math.round(Math.min(s.paperWidthMm === 58 ? 260 : 520, s.logoWidthMm * 8));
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

/** Templates are GONE (owner Dec 25, 2026). This stays only so
 *  old callers keep compiling: whatever template is asked for,
 *  the answer is the one fixed slip design. */
export function applySlipTemplate(
  settings: RetailPrinterSettings,
  template: SlipTemplate,
): RetailPrinterSettings {
  void template;
  return normalizePrinterSettings(settings);
}

// ---------------------------------------------------------------------------
// Shop-wide slip design (owner Dec 22, 2026: "slip template apply
// nahi ho raha"). The design was saved only in this browser's
// localStorage, so a slip printed from another PC, a counter, or
// the offline app kept the old Classic design. The DESIGN fields
// (template, font, logo, margins, spacing, header/footer) now
// also save shop-wide on the server (tenant_settings.
// retail_slip_design, migration 259; tenant_settings syncs live
// <-> offline) and every print path applies the shop design.
// Printer NAMES, copies and auto-cut stay per-PC.
// ---------------------------------------------------------------------------

export type SlipDesign = Pick<
  RetailPrinterSettings,
  | "paperWidthMm" | "template" | "fontWeight" | "fontWeightValue"
  | "fontFamily" | "headingsBold" | "fontSizePt" | "fontSize" | "logo" | "logoSize"
  | "logoWidthMm" | "headerText" | "footerText" | "bottomFeedLines"
  | "topFeedLines" | "leftMarginMm" | "rightMarginMm" | "topMarginMm"
  | "bottomMarginMm" | "lineSpacing"
  | "lineSpacingValue" | "headerLines" | "headerLayout" | "headerAlign"
>;

export function slipDesignOf(settings: RetailPrinterSettings): SlipDesign {
  const s = normalizePrinterSettings(settings);
  return {
    paperWidthMm: s.paperWidthMm,
    template: s.template,
    fontWeight: s.fontWeight,
    fontWeightValue: s.fontWeightValue,
    fontFamily: s.fontFamily,
    headingsBold: s.headingsBold,
    fontSizePt: s.fontSizePt,
    fontSize: s.fontSize,
    logo: s.logo,
    logoSize: s.logoSize,
    logoWidthMm: s.logoWidthMm,
    headerText: s.headerText,
    footerText: s.footerText,
    bottomFeedLines: s.bottomFeedLines,
    topFeedLines: s.topFeedLines,
    leftMarginMm: s.leftMarginMm,
    rightMarginMm: s.rightMarginMm,
    topMarginMm: s.topMarginMm,
    bottomMarginMm: s.bottomMarginMm,
    lineSpacing: s.lineSpacing,
    lineSpacingValue: s.lineSpacingValue,
    headerLines: s.headerLines,
    headerLayout: s.headerLayout,
    headerAlign: s.headerAlign,
  };
}

/** Templates/shop designs are GONE (owner Dec 25, 2026): a
 *  saved shop design can no longer change any print. This stays
 *  so old callers keep compiling — it simply returns this PC's
 *  settings normalized, which already pins the one fixed slip
 *  design. The saved design value is ignored on purpose. */
export function withShopSlipDesign(
  settings: RetailPrinterSettings,
  design: unknown,
): RetailPrinterSettings {
  void design;
  return normalizePrinterSettings(settings);
}
