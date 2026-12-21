// Premium slip design language (owner Dec 12, 2026 ~05:22:
// "hmari sari invoice premium honi chahye") — ONE design
// language for every invoice / receipt / slip the shop prints:
// Sales Invoice (A4 + thermal), Supplier Payment Receipt,
// Customer Receipt, Purchase Return slip, GRN receipt, credit
// bill slip, Head Office slip, receiving slip.
//
// Thermal (80mm) form: centred shop name / branch / address /
// phone, a bold title band, a bordered meta box (receipt no,
// date, party, counter, MOP), a ruled items table, a prominent
// totals block, the payment split, "Thank you" and the AsanTech
// brand footer. No competitor branding anywhere — every slip closes
// with "Powered by asanaipos.com" only.
//
// Pure HTML-string helpers (the retail-slip-html pattern):
// figures are never computed here, only laid out. Every helper
// escapes its own text inputs, so callers pass raw strings.
//
// Relative imports, deliberately: unit-tested with plain
import { DEMO_POWERED_BY, isDemoMode } from "./demo-mode.ts";
// `node --test`, which cannot resolve the "@..." alias.

import {
  ALKAREEM_SLIP_LOGO_PNG_DATA_URI,
  isAlkareemShopName,
} from "./retail-slip-logo.ts";

export function escPremium(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** The centred title band every premium slip carries under the
 *  shop header — e.g. "SALES INVOICE", "GOODS RECEIVED NOTE",
 *  "CUSTOMER LEDGER". Double rules top + bottom, bold,
 *  letter-spaced, so the document type reads at a glance.
 *  `headingWeight` (owner Dec 25, 2026: headings bold ya
 *  normal ka option) replaces the 800 when the caller passes
 *  the slip settings' heading weight; absent = 800 as today. */
export function premiumSlipTitleHtml(title: string, headingWeight?: number): string {
  return (
    `<div style="text-align:center;border-top:2px solid #111;border-bottom:2px solid #111;` +
    `margin:10px 0 0;padding:6px 0;` +
    `font-size:15px;font-weight:${headingWeight ?? 800};letter-spacing:2.5px;">` +
    `${escPremium(title)}</div>`
  );
}

/** The shop header every premium slip opens with: shop name
 *  (small when it came from the slip shop-name setting),
 *  branch, address, phone — then the title band. */
export function premiumSlipHeaderHtml(input: {
  shopName: string;
  shopNameSmall?: boolean;
  branchName?: string | null;
  branchAddress?: string | null;
  branchPhone?: string | null;
  title: string;
  /** Printer settings (owner Dec 22): logo on/off + size, and
   *  the slip template. Absent = today's header exactly. */
  logo?: boolean;
  logoWidthPx?: number;
  /** Headings bold/normal option (owner Dec 25, 2026): the CSS
   *  weight for the shop name + title band. Absent = today's
   *  bold headings. */
  headingWeight?: number;
  template?: "classic" | "premium" | "compact" | "modern" | "minimal" | "boxed" | "elegant" | "bold" | "narrow" | "ledger";
}): string {
  const nameSize = input.shopNameSmall ? 13 : 17;
  const hw = input.headingWeight;
  // Owner Dec 15: Alkareem logo at the top instead of the shop
  // name (cropped, big, B/W); branch/address/phones below it.
  // Logo off in Printer settings brings the shop name back.
  const showLogo = input.logo !== false && isAlkareemShopName(input.shopName);
  const headerTop = showLogo
    ? `<img src="${ALKAREEM_SLIP_LOGO_PNG_DATA_URI}" alt="AL-KAREEM CASH &amp; CARRY" style="display:block;margin:0 auto;width:${input.logoWidthPx ?? 160}px;max-width:100%;height:auto;"/>`
    : `<div style="font-size:${nameSize}px;font-weight:${hw ?? 800};">${escPremium(input.shopName)}</div>`;
  return (
    `<div style="text-align:center;">` +
    headerTop +
    (input.branchName
      ? `<div style="font-size:12px;">${escPremium(input.branchName)}</div>`
      : "") +
    (input.branchAddress
      ? `<div style="font-size:12px;">${escPremium(input.branchAddress)}</div>`
      : "") +
    (input.branchPhone
      ? `<div style="font-size:12px;">Phone: ${escPremium(input.branchPhone)}</div>`
      : "") +
    `</div>` +
    (() => {
      const styles: Record<string, string> = {
        premium: "border-top:2px solid #111;border-bottom:2px solid #111;margin:12px 0 0;padding:8px 0;font-size:17px;font-weight:800;letter-spacing:3px;",
        compact: "border-top:1px solid #111;border-bottom:1px solid #111;margin:6px 0 0;padding:3px 0;font-size:13px;font-weight:800;letter-spacing:1.5px;",
        modern: "border-top:1px solid #111;margin:12px 0 0;padding:8px 0 2px;font-size:16px;font-weight:700;letter-spacing:4px;",
        minimal: "margin:10px 0 0;padding:2px 0;font-size:14px;font-weight:600;letter-spacing:2px;",
        boxed: "border:2px solid #111;margin:10px 0 0;padding:7px 0;font-size:15px;font-weight:800;letter-spacing:2px;",
        elegant: "border-top:1px solid #111;border-bottom:3px double #111;margin:12px 0 0;padding:7px 0;font-size:16px;font-weight:700;letter-spacing:3px;",
        bold: "border-top:3px solid #111;border-bottom:3px solid #111;margin:10px 0 0;padding:8px 0;font-size:18px;font-weight:900;letter-spacing:2px;",
        narrow: "border-top:1px dashed #111;border-bottom:1px dashed #111;margin:8px 0 0;padding:4px 0;font-size:14px;font-weight:700;letter-spacing:1px;",
        ledger: "border-top:1px solid #111;border-bottom:1px solid #111;margin:8px 0 0;padding:5px 0;font-size:14px;font-weight:700;letter-spacing:1px;",
      };
      const style = styles[input.template ?? "classic"];
      return style
        ? `<div style="text-align:center;${hw !== undefined ? style.replace(/font-weight:\d+/, `font-weight:${hw}`) : style}">${escPremium(input.title)}</div>`
        : premiumSlipTitleHtml(input.title, hw);
    })()
  );
}

/** The bordered meta box: receipt no / date / party / counter /
 *  MOP rows the caller already built (each row is one
 *  `premiumSlipMetaRow` or the caller's own row html). */
export function premiumSlipMetaBoxHtml(rowsHtml: string): string {
  return (
    `<div style="border:1px solid #111;margin-top:10px;` +
    `padding:6px 8px;font-size:12px;">${rowsHtml}</div>`
  );
}

/** One meta-box row: label left, value right. */
export function premiumSlipMetaRowHtml(
  label: string,
  value: string,
): string {
  return (
    `<table style="width:100%;border-collapse:collapse;"><tr>` +
    `<td style="text-align:left;vertical-align:top;">${label}</td>` +
    `<td style="text-align:right;vertical-align:top;">${value}</td>` +
    `</tr></table>`
  );
}

/** The prominent totals line every premium slip closes its
 *  figures with — e.g. "NET AMOUNT: 8,600". */
export function premiumSlipTotalHtml(
  label: string,
  value: string,
): string {
  return (
    `<div style="border-top:3px double #111;margin:8px 0 0;` +
    `padding-top:6px;text-align:right;">` +
    `<span style="font-size:15px;font-weight:800;">${escPremium(label)}: ${value}</span>` +
    `</div>`
  );
}

/** The close every premium slip shares: a "Thank you" line,
 *  then the AsanTech brand footer — the ONLY brand on any
 *  slip. The thank-you text defaults to the sales slip's own
 *  line; pass null to print the footer alone. */
export function premiumSlipFooterHtml(thankYou?: string | null): string {
  const line =
    thankYou === null
      ? ""
      : `<div style="text-align:center;font-size:12px;">${escPremium(
          thankYou ?? "PLEASE VISIT AGAIN ...... THANKS",
        )}</div>`;
  return (
    `<div style="border-top:1px dashed #111;margin:8px 0;"></div>` +
    line +
    `<div style="border-top:1px dotted #999;margin:10px 24px 0;"></div>` +
    (isDemoMode()
      ? `<div style="text-align:center;margin-top:4px;font-size:10px;letter-spacing:1.5px;color:#555;">${DEMO_POWERED_BY}</div>`
      : `<div style="text-align:center;margin-top:4px;font-size:10px;` +
        `letter-spacing:1.5px;color:#555;">Powered by ` +
        `<span style="font-weight:700;color:#333;">asanaipos.com</span></div>`)
  );
}
