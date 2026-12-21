import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireRole,
  audit,
  badRequest,
  optBool,
  optString,
  readJson,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { priceToPaisa } from "@/lib/money";
import { validatePanelLayoutInput, type TillPanelLayout } from "@/lib/till-panel";
import {
  validatePrepEstimatesInput,
  type PrepEstimates,
} from "@/lib/prep-estimates";
import {
  validateHomeWidgetsInput,
  type HomeWidgetMap,
} from "@/lib/home-widgets";
import { validateBrandColorInput } from "@/lib/brand-color";
import {
  isPaperModeSweep,
  normalizeKitchenMode,
  validateKitchenModeInput,
  type KitchenMode,
} from "@/lib/kitchen-mode";
import { autoAckOutstandingTickets } from "@/lib/kot";
import { isRetailFamilyBusinessType } from "@/lib/business-type";
import { validatePrinterNameInput } from "@/lib/qz-print";
import { demoGuard } from "@/lib/demo-guard";

const COLS = `tenant_id, currency_code, currency_symbol, rounding_rule,
  receipt_header, receipt_footer, receipt_show_tax_breakdown, receipt_show_qr,
  receipt_paper_width_mm, receipt_language, kds_stale_minutes, delivery_fee_paisa,
  rider_fee_paisa, receipt_paper, receipt_logo_url, receipt_logo_width_px,
  receipt_logo_align, receipt_logo_border, receipt_show_amount_words,
  receipt_show_menu_qr, receipt_show_token, till_panel_layout,
  est_prep_by_type, home_widgets, brand_color, color_scheme, desi_sticky_panel, kitchen_mode,
  charges_dine_in_only, kitchen_printer_name, cashier_printer_name,
  created_at, updated_at`;

const DEFAULTS = {
  tenant_id: null as string | null,
  currency_code: "PKR",
  currency_symbol: "Rs",
  rounding_rule: "none",
  receipt_header: null,
  receipt_footer: null,
  receipt_show_tax_breakdown: true,
  receipt_show_qr: false,
  receipt_paper_width_mm: 80,
  receipt_language: "english",
  kds_stale_minutes: 10,
  delivery_fee_paisa: 0,
  rider_fee_paisa: 0,
  // Invoice Studio (027): everything new defaults to the pre-027
  // receipt — '80' paper, no logo, all three extras OFF.
  receipt_paper: "80",
  receipt_logo_url: null,
  receipt_logo_width_px: 120,
  receipt_logo_align: "center",
  receipt_logo_border: false,
  receipt_show_amount_words: false,
  receipt_show_menu_qr: false,
  receipt_show_token: false,
  till_panel_layout: null,
  est_prep_by_type: null,
  // Display Customize (029): null = the standard dashboard (all on).
  home_widgets: null,
  // Desi till brand colour (045): null = the default orange #F97316.
  brand_color: null,
  // Retail color scheme builder (200): null = no custom scheme (the
  // current Alkareem look). A saved value is the lib/color-scheme.ts
  // shape { light: {...}, dark: {...} }.
  color_scheme: null,
  // Desi till sticky order panel (082): true = the owner-approved
  // sticky panel is the default — a tenant that never saved the
  // switch gets the sticky panel; false is an explicit opt-out.
  desi_sticky_panel: true,
  // Kitchen handling mode (050): 'kds' = the pre-050 behaviour.
  kitchen_mode: "kds",
  // Dine-in only charges (068): false = the pre-068 behaviour
  // (service charges and tax price on every order type).
  charges_dine_in_only: false,
  // QZ Tray printer names (077): null = direct printing not
  // configured; every print keeps the browser path.
  kitchen_printer_name: null as string | null,
  cashier_printer_name: null as string | null,
};

const ROUNDING_RULES = ["none", "nearest_rupee", "nearest_5", "nearest_10"];
const RECEIPT_LANGUAGES = ["english", "urdu", "both"];
const RECEIPT_PAPERS = ["58", "80", "112", "a4"];
const RECEIPT_LOGO_ALIGNS = ["left", "center", "right"];

// GET /api/settings/general — tenant settings (defaults when no row yet).
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ["owner", "supervisor", "cashier", "waiter"]);
  if (denied) return denied;
  const { settings, businessType } = await withTenant(
    session.tenantId,
    async (client) => {
      const res = await client.query(
        `SELECT ${COLS} FROM tenant_settings WHERE tenant_id = $1`,
        [session.tenantId],
      );
      const t = await client.query<{ business_type: string }>(
        "SELECT business_type FROM tenants WHERE id = $1",
        [session.tenantId],
      );
      return {
        settings: res.rows[0] ?? { ...DEFAULTS, tenant_id: session.tenantId },
        businessType: t.rows[0]?.business_type ?? null,
      };
    },
  );
  // Brand colour (045) started as a Desi Restaurant Pack field;
  // since the Alkareem branding order (6 Dec 2026) retail-family
  // payloads carry it too (the shell themes from it — see
  // lib/brand-theme.ts). Restaurant-family payloads still do not
  // carry the key at all. The sticky order panel switch (082)
  // stays desi-only. Kitchen mode (050) is a restaurant-family
  // field: a retail tenant's payload does not carry the key at
  // all (retail has no kitchen).
  let out: Record<string, unknown> = settings;
  if (businessType !== "desi_restaurant") {
    const { desi_sticky_panel: _desiStickyPanel, ...rest } = out;
    out = rest;
    if (!isRetailFamilyBusinessType(businessType)) {
      const {
        brand_color: _brandColor,
        color_scheme: _colorScheme,
        ...rest2
      } = out;
      out = rest2;
    }
  }
  if (businessType === "retail") {
    const {
      kitchen_mode: _kitchenMode,
      kitchen_printer_name: _kitchenPrinter,
      cashier_printer_name: _cashierPrinter,
      ...rest
    } = out;
    out = rest;
  }
  return NextResponse.json({ settings: out });
}

// PUT /api/settings/general — upsert the tenant's settings row.
export async function PUT(req: Request) {
  const demoBlockedRes = demoGuard();
  if (demoBlockedRes) return demoBlockedRes;
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ["owner"], { pin: true });
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  const currencyCode = optString(body.currencyCode, 8);
  if (currencyCode === undefined) return badRequest("currencyCode must be a string");
  const currencySymbol = optString(body.currencySymbol, 8);
  if (currencySymbol === undefined) return badRequest("currencySymbol must be a string");
  const roundingRule = body.roundingRule ?? "none";
  if (!ROUNDING_RULES.includes(roundingRule as string)) {
    return badRequest(`roundingRule must be one of: ${ROUNDING_RULES.join(", ")}`);
  }
  const header = optString(body.receiptHeader, 500);
  if (header === undefined) return badRequest("receiptHeader must be a string");
  const footer = optString(body.receiptFooter, 500);
  if (footer === undefined) return badRequest("receiptFooter must be a string");
  const paperWidth = body.receiptPaperWidthMm ?? 80;
  if (paperWidth !== 58 && paperWidth !== 80) {
    return badRequest("receiptPaperWidthMm must be 58 or 80");
  }
  // Receipt language (schema 018): like the fees below, an ABSENT key
  // keeps the stored value — the Kitchen card saves through this same
  // endpoint and must never silently reset the receipt language.
  const receiptLanguage = body.receiptLanguage;
  if (
    receiptLanguage !== undefined &&
    !RECEIPT_LANGUAGES.includes(receiptLanguage as string)
  ) {
    return badRequest(
      `receiptLanguage must be one of: ${RECEIPT_LANGUAGES.join(", ")}`,
    );
  }
  const kdsStaleMinutes = body.kdsStaleMinutes ?? 10;
  if (
    typeof kdsStaleMinutes !== "number" ||
    !Number.isInteger(kdsStaleMinutes) ||
    kdsStaleMinutes < 1 ||
    kdsStaleMinutes > 240
  ) {
    return badRequest("kdsStaleMinutes must be an integer between 1 and 240");
  }

  // Delivery/rider fees (Phase 6): rupees ("deliveryFee") or paisa
  // ("deliveryFeePaisa"). Absent keys KEEP the stored values — these
  // fields are edited from a different card than the receipt fields, and
  // a save there must never silently zero the fees.
  const feeField = (
    rupeesKey: string,
    paisaKey: string,
  ): number | null | undefined => {
    if (body[rupeesKey] === undefined && body[paisaKey] === undefined) {
      return undefined;
    }
    return priceToPaisa({ price: body[rupeesKey], pricePaisa: body[paisaKey] });
  };
  const deliveryFee = feeField("deliveryFee", "deliveryFeePaisa");
  if (deliveryFee === null) {
    return badRequest("deliveryFee must be a non-negative amount");
  }
  const riderFee = feeField("riderFee", "riderFeePaisa");
  if (riderFee === null) {
    return badRequest("riderFee must be a non-negative amount");
  }

  // Invoice Studio (027): the receipt-branding fields follow the same
  // ABSENT-keeps-stored rule as the fees above — the Receipt card owns
  // them, but the Kitchen card saves through this endpoint too and
  // must never reset a logo or paper choice it never showed. Shape is
  // validated here; the keep-current resolution happens below. The
  // logo URL itself is NOT accepted here at all: it is written only by
  // the logo upload route, so a settings save can never invent one.
  const receiptPaper = body.receiptPaper;
  if (
    receiptPaper !== undefined &&
    !RECEIPT_PAPERS.includes(receiptPaper as string)
  ) {
    return badRequest(
      `receiptPaper must be one of: ${RECEIPT_PAPERS.join(", ")}`,
    );
  }
  const receiptLogoWidthPx = body.receiptLogoWidthPx;
  if (
    receiptLogoWidthPx !== undefined &&
    (typeof receiptLogoWidthPx !== "number" ||
      !Number.isInteger(receiptLogoWidthPx) ||
      receiptLogoWidthPx < 60 ||
      receiptLogoWidthPx > 200)
  ) {
    return badRequest("receiptLogoWidthPx must be an integer between 60 and 200");
  }
  const receiptLogoAlign = body.receiptLogoAlign;
  if (
    receiptLogoAlign !== undefined &&
    !RECEIPT_LOGO_ALIGNS.includes(receiptLogoAlign as string)
  ) {
    return badRequest(
      `receiptLogoAlign must be one of: ${RECEIPT_LOGO_ALIGNS.join(", ")}`,
    );
  }
  // Schema 024 till fields — like the fees above, an ABSENT key keeps
  // the stored value (the till's Customize mode, the Settings estimate
  // card and the receipt/kitchen cards all save through surfaces that
  // must never clobber each other). An explicit null RESETS the field
  // (layout → standard; estimates → defaults).
  let tillPanelLayout: TillPanelLayout | null | undefined;
  if (body.tillPanelLayout !== undefined && body.tillPanelLayout !== null) {
    const parsed = validatePanelLayoutInput(body.tillPanelLayout);
    if ("error" in parsed) return badRequest(parsed.error);
    tillPanelLayout = parsed.layout;
  } else if (body.tillPanelLayout === null) {
    tillPanelLayout = null;
  }
  let estPrepByType: PrepEstimates | null | undefined;
  if (body.estPrepByType !== undefined && body.estPrepByType !== null) {
    const parsed = validatePrepEstimatesInput(body.estPrepByType);
    if ("error" in parsed) return badRequest(parsed.error);
    estPrepByType = parsed.estimates;
  } else if (body.estPrepByType === null) {
    estPrepByType = null;
  }
  // Home dashboard widgets (Display Customize, schema 029): like the
  // fields above, an ABSENT "homeWidgets" key keeps the stored value —
  // the Receipt/Kitchen cards save through this same endpoint and must
  // never silently reset the tenant's Home layout. An explicit null
  // resets to the standard dashboard; an object must be the full,
  // strictly-validated visibility map (lib/home-widgets).
  let homeWidgets: HomeWidgetMap | null | undefined;
  if (body.homeWidgets !== undefined && body.homeWidgets !== null) {
    const parsed = validateHomeWidgetsInput(body.homeWidgets);
    if ("error" in parsed) return badRequest(parsed.error);
    homeWidgets = parsed.widgets;
  } else if (body.homeWidgets === null) {
    homeWidgets = null;
  }

  // Desi till brand colour (schema 045): same absent-keeps-stored /
  // explicit-null-resets rule as the fields above. The value is a
  // Desi Restaurant Pack setting: only a desi_restaurant tenant may
  // write it at all — the hex is validated here, and the business
  // type is the DB's truth, re-read for this check (a crafted body
  // from a restaurant/retail owner is refused, never stored).
  let brandColor: string | null | undefined;
  if (body.brandColor !== undefined && body.brandColor !== null) {
    const parsed = validateBrandColorInput(body.brandColor);
    if ("error" in parsed) return badRequest(parsed.error);
    brandColor = parsed.color;
  } else if (body.brandColor === null) {
    brandColor = null;
  }
  // Desi till sticky order panel (schema 082): absent key keeps the
  // stored value (every other settings card saves through this
  // endpoint and must never reset the switch). A present key must be
  // a real boolean; the Desi-only write gate is below with the brand
  // colour's.
  let desiStickyPanel: boolean | undefined;
  if (body.desiStickyPanel !== undefined) {
    const parsed = optBool(body.desiStickyPanel);
    if (parsed === undefined) {
      return badRequest("desiStickyPanel must be a boolean");
    }
    desiStickyPanel = parsed;
  }
  // Kitchen handling mode (schema 050): absent key keeps the stored
  // value (the Receipt/Display cards save through this endpoint too
  // and must never reset the kitchen's mode). A present key must be
  // exactly 'kds' or 'paper' — validated here; the retail refusal is
  // below with the brand colour's.
  let kitchenMode: KitchenMode | undefined;
  if (body.kitchenMode !== undefined) {
    const parsed = validateKitchenModeInput(body.kitchenMode);
    if ("error" in parsed) return badRequest(parsed.error);
    kitchenMode = parsed.mode;
  }
  // Dine-in only charges (schema 068): absent key keeps the stored
  // value (the Receipt/Kitchen cards save through this endpoint too
  // and must never reset it). A present key must be a real boolean.
  let chargesDineInOnly: boolean | undefined;
  if (body.chargesDineInOnly !== undefined) {
    const parsed = optBool(body.chargesDineInOnly);
    if (parsed === undefined) {
      return badRequest("chargesDineInOnly must be a boolean");
    }
    chargesDineInOnly = parsed;
  }
  // QZ Tray printer names (schema 077): absent key keeps the stored
  // value (every other settings card saves through this endpoint
  // and must never clear the mapping); a present key must be a
  // string of at most 200 chars, and blank/null clears it — the
  // names are the printer names as the cashier PC knows them, and
  // they only ever ROUTE prints (a wrong name fails one print job
  // into the on-screen fallback, never a sale).
  let kitchenPrinterName: string | null | undefined;
  if (body.kitchenPrinterName !== undefined) {
    const parsed = validatePrinterNameInput(body.kitchenPrinterName);
    if ("error" in parsed) {
      return badRequest(`kitchenPrinterName: ${parsed.error}`);
    }
    kitchenPrinterName = parsed.name;
  }
  let cashierPrinterName: string | null | undefined;
  if (body.cashierPrinterName !== undefined) {
    const parsed = validatePrinterNameInput(body.cashierPrinterName);
    if ("error" in parsed) {
      return badRequest(`cashierPrinterName: ${parsed.error}`);
    }
    cashierPrinterName = parsed.name;
  }
  // The tenant's business type (DB truth) — gates the brand colour
  // write above and shapes the response below.
  const businessType = await withTenant(session.tenantId, async (client) => {
    const t = await client.query<{ business_type: string }>(
      "SELECT business_type FROM tenants WHERE id = $1",
      [session.tenantId],
    );
    return t.rows[0]?.business_type ?? null;
  });
  if (body.brandColor !== undefined && businessType !== "desi_restaurant") {
    return badRequest(
      "brandColor is only available for Desi Restaurant tenants",
    );
  }
  if (
    body.desiStickyPanel !== undefined &&
    businessType !== "desi_restaurant"
  ) {
    return badRequest(
      "desiStickyPanel is only available for Desi Restaurant tenants",
    );
  }
  if (body.kitchenMode !== undefined && businessType === "retail") {
    return badRequest(
      "kitchenMode is only available for restaurant tenants",
    );
  }
  if (
    (body.kitchenPrinterName !== undefined ||
      body.cashierPrinterName !== undefined) &&
    businessType === "retail"
  ) {
    return badRequest(
      "printer names are only available for restaurant tenants",
    );
  }

  const row = await withTenant(session.tenantId, async (client) => {
    const current = await client.query<{
      delivery_fee_paisa: number;
      rider_fee_paisa: number;
      receipt_language: string;
      receipt_paper: string;
      receipt_logo_url: string | null;
      receipt_logo_width_px: number;
      receipt_logo_align: string;
      receipt_logo_border: boolean;
      receipt_show_amount_words: boolean;
      receipt_show_menu_qr: boolean;
      till_panel_layout: TillPanelLayout | null;
      est_prep_by_type: PrepEstimates | null;
      receipt_show_token: boolean;
      home_widgets: HomeWidgetMap | null;
      brand_color: string | null;
      desi_sticky_panel: boolean | null;
      kitchen_mode: string | null;
      charges_dine_in_only: boolean | null;
      kitchen_printer_name: string | null;
      cashier_printer_name: string | null;
    }>(
      `SELECT delivery_fee_paisa, rider_fee_paisa, receipt_language,
              receipt_paper, receipt_logo_url, receipt_logo_width_px,
              receipt_logo_align, receipt_logo_border,
              receipt_show_amount_words, receipt_show_menu_qr,
              receipt_show_token, till_panel_layout, est_prep_by_type,
              home_widgets, brand_color, desi_sticky_panel, kitchen_mode,
              charges_dine_in_only, kitchen_printer_name, cashier_printer_name
         FROM tenant_settings WHERE tenant_id = $1`,
      [session.tenantId],
    );
    const cur = current.rows[0];
    const deliveryFeePaisa = deliveryFee ?? cur?.delivery_fee_paisa ?? 0;
    const riderFeePaisa = riderFee ?? cur?.rider_fee_paisa ?? 0;
    const receiptLanguageValue =
      (receiptLanguage as string | undefined) ??
      cur?.receipt_language ??
      "english";
    const receiptPaperValue =
      (receiptPaper as string | undefined) ?? cur?.receipt_paper ?? "80";
    const receiptLogoUrlValue = cur?.receipt_logo_url ?? null;
    const receiptLogoWidthPxValue =
      (receiptLogoWidthPx as number | undefined) ??
      cur?.receipt_logo_width_px ??
      120;
    const receiptLogoAlignValue =
      (receiptLogoAlign as string | undefined) ??
      cur?.receipt_logo_align ??
      "center";
    const receiptLogoBorderValue =
      optBool(body.receiptLogoBorder) ?? cur?.receipt_logo_border ?? false;
    const receiptShowAmountWordsValue =
      optBool(body.receiptShowAmountWords) ??
      cur?.receipt_show_amount_words ??
      false;
    const receiptShowMenuQrValue =
      optBool(body.receiptShowMenuQr) ?? cur?.receipt_show_menu_qr ?? false;
    const receiptShowTokenValue =
      optBool(body.receiptShowToken) ?? cur?.receipt_show_token ?? false;
    const tillPanelLayoutValue =
      tillPanelLayout !== undefined
        ? tillPanelLayout
        : (current.rows[0]?.till_panel_layout ?? null);
    const estPrepByTypeValue =
      estPrepByType !== undefined
        ? estPrepByType
        : (current.rows[0]?.est_prep_by_type ?? null);
    const homeWidgetsValue =
      homeWidgets !== undefined
        ? homeWidgets
        : (current.rows[0]?.home_widgets ?? null);
    const brandColorValue =
      brandColor !== undefined
        ? brandColor
        : (current.rows[0]?.brand_color ?? null);
    // Sticky panel (082): an absent key keeps the stored value, and
    // a stored NULL (a row written before the column existed in a
    // save path) resolves to the default ON — never OFF.
    const desiStickyPanelValue =
      desiStickyPanel !== undefined
        ? desiStickyPanel
        : (cur?.desi_sticky_panel ?? true);
    const kitchenModeBefore = normalizeKitchenMode(cur?.kitchen_mode);
    const kitchenModeValue: KitchenMode =
      kitchenMode !== undefined ? kitchenMode : kitchenModeBefore;
    const chargesDineInOnlyValue =
      chargesDineInOnly !== undefined
        ? chargesDineInOnly
        : (cur?.charges_dine_in_only ?? false);
    const kitchenPrinterNameValue =
      kitchenPrinterName !== undefined
        ? kitchenPrinterName
        : (cur?.kitchen_printer_name ?? null);
    const cashierPrinterNameValue =
      cashierPrinterName !== undefined
        ? cashierPrinterName
        : (cur?.cashier_printer_name ?? null);
    const res = await client.query(
      `INSERT INTO tenant_settings
         (tenant_id, currency_code, currency_symbol, rounding_rule,
          receipt_header, receipt_footer, receipt_show_tax_breakdown,
          receipt_show_qr, receipt_paper_width_mm, receipt_language, kds_stale_minutes,
          delivery_fee_paisa, rider_fee_paisa,
          receipt_paper, receipt_logo_url, receipt_logo_width_px,
          receipt_logo_align, receipt_logo_border, receipt_show_amount_words,
          receipt_show_menu_qr, receipt_show_token, till_panel_layout,
          est_prep_by_type, home_widgets, brand_color, kitchen_mode,
          charges_dine_in_only, kitchen_printer_name, cashier_printer_name,
          desi_sticky_panel)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24::jsonb,$25,$26,$27,$28,$29,$30)
       ON CONFLICT (tenant_id) DO UPDATE SET
         currency_code = EXCLUDED.currency_code,
         currency_symbol = EXCLUDED.currency_symbol,
         rounding_rule = EXCLUDED.rounding_rule,
         receipt_header = EXCLUDED.receipt_header,
         receipt_footer = EXCLUDED.receipt_footer,
         receipt_show_tax_breakdown = EXCLUDED.receipt_show_tax_breakdown,
         receipt_show_qr = EXCLUDED.receipt_show_qr,
         receipt_paper_width_mm = EXCLUDED.receipt_paper_width_mm,
         receipt_language = EXCLUDED.receipt_language,
         kds_stale_minutes = EXCLUDED.kds_stale_minutes,
         delivery_fee_paisa = EXCLUDED.delivery_fee_paisa,
         rider_fee_paisa = EXCLUDED.rider_fee_paisa,
         receipt_paper = EXCLUDED.receipt_paper,
         receipt_logo_url = EXCLUDED.receipt_logo_url,
         receipt_logo_width_px = EXCLUDED.receipt_logo_width_px,
         receipt_logo_align = EXCLUDED.receipt_logo_align,
         receipt_logo_border = EXCLUDED.receipt_logo_border,
         receipt_show_amount_words = EXCLUDED.receipt_show_amount_words,
         receipt_show_menu_qr = EXCLUDED.receipt_show_menu_qr,
         receipt_show_token = EXCLUDED.receipt_show_token,
         till_panel_layout = EXCLUDED.till_panel_layout,
         est_prep_by_type = EXCLUDED.est_prep_by_type,
         home_widgets = EXCLUDED.home_widgets,
         brand_color = EXCLUDED.brand_color,
         kitchen_mode = EXCLUDED.kitchen_mode,
         charges_dine_in_only = EXCLUDED.charges_dine_in_only,
         kitchen_printer_name = EXCLUDED.kitchen_printer_name,
         cashier_printer_name = EXCLUDED.cashier_printer_name,
         desi_sticky_panel = EXCLUDED.desi_sticky_panel,
         updated_at = now()
       RETURNING ${COLS}`,
      [
        session.tenantId,
        currencyCode || "PKR",
        currencySymbol || "Rs",
        roundingRule,
        header,
        footer,
        optBool(body.receiptShowTaxBreakdown) ?? true,
        optBool(body.receiptShowQr) ?? false,
        paperWidth,
        receiptLanguageValue,
        kdsStaleMinutes,
        deliveryFeePaisa,
        riderFeePaisa,
        receiptPaperValue,
        receiptLogoUrlValue,
        receiptLogoWidthPxValue,
        receiptLogoAlignValue,
        receiptLogoBorderValue,
        receiptShowAmountWordsValue,
        receiptShowMenuQrValue,
        receiptShowTokenValue,
        tillPanelLayoutValue ? JSON.stringify(tillPanelLayoutValue) : null,
        estPrepByTypeValue ? JSON.stringify(estPrepByTypeValue) : null,
        homeWidgetsValue === null ? null : JSON.stringify(homeWidgetsValue),
        brandColorValue,
        kitchenModeValue,
        chargesDineInOnlyValue,
        kitchenPrinterNameValue,
        cashierPrinterNameValue,
        desiStickyPanelValue,
      ],
    );
    // Paper mode switch-on (schema 050): the moment the mode flips
    // kds -> paper, every ticket still waiting for an acknowledgement
    // nobody can give is auto-acknowledged by the system — same
    // transaction, so the board can never show paper mode with a
    // stuck backlog. Switching back to 'kds' sweeps nothing (tickets
    // already acknowledged stay acknowledged; new ones wait again).
    let paperSweepCount = 0;
    if (isPaperModeSweep(kitchenModeBefore, kitchenModeValue)) {
      paperSweepCount = await autoAckOutstandingTickets(
        client,
        session.tenantId,
      );
      await audit(client, session, "settings.kitchen_mode", "tenant_settings", session.tenantId, {
        from: kitchenModeBefore,
        to: kitchenModeValue,
        auto_acknowledged: paperSweepCount,
        acknowledged_via: "paper_mode",
      });
    }
    await audit(client, session, "settings.general.update", "tenant_settings", session.tenantId, {
      rounding_rule: roundingRule,
      home_widgets_updated: homeWidgets !== undefined,
      brand_color_updated: brandColor !== undefined,
      kitchen_mode_updated: kitchenMode !== undefined,
      kitchen_mode: kitchenModeValue,
      paper_sweep_auto_acknowledged: paperSweepCount,
      charges_dine_in_only_updated: chargesDineInOnly !== undefined,
      charges_dine_in_only: chargesDineInOnlyValue,
      desi_sticky_panel_updated: desiStickyPanel !== undefined,
      desi_sticky_panel: desiStickyPanelValue,
      qz_printer_names_updated:
        kitchenPrinterName !== undefined || cashierPrinterName !== undefined,
    });
    return res.rows[0];
  });
  // Same disclosure rules as GET: non-desi tenants never see the
  // brand colour or sticky panel keys; retail tenants never see the
  // kitchen mode key. The color scheme follows the GET rule (desi +
  // retail-family keep it; everyone else never sees the key).
  let out: Record<string, unknown> = row;
  if (businessType !== "desi_restaurant") {
    const {
      brand_color: _brandColor,
      desi_sticky_panel: _desiStickyPanel,
      ...rest
    } = out;
    out = rest;
    if (!isRetailFamilyBusinessType(businessType)) {
      const { color_scheme: _colorScheme, ...rest2 } = out;
      out = rest2;
    }
  }
  if (businessType === "retail") {
    const {
      kitchen_mode: _kitchenMode,
      kitchen_printer_name: _kitchenPrinter,
      cashier_printer_name: _cashierPrinter,
      ...rest
    } = out;
    out = rest;
  }
  return NextResponse.json({ settings: out });
}
