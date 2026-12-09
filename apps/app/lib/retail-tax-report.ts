// FBR / PRA invoice-wise sales tax reports (owner Dec 9, 2026
// "han bna do", Nimbus copy 5/5) — pure logic. No DB, no network,
// no server imports; the DB side is lib/retail-tax-report-store.ts.
//
// HONESTY RULE (same as lib/retail-fbr.ts): this build has NO FBR
// or PRA credentials, calls NO authority endpoint, and produces NO
// FBR invoice number or QR. The reports are the shop's own filing
// record, built only from the tax figures STORED on each completed
// bill (066) — tax is never recomputed from today's settings and
// never invented: a bill sold with GST off shows tax Rs 0.
//
// Taxable value = total − stored tax, for both pricing modes:
//   tax-exclusive: total = taxable + tax
//   tax-inclusive: total already contains the tax
// so taxable + tax = total on every row, and the totals reconcile
// exactly. (The older month summary labels the inclusive gross as
// "taxable sales"; this invoice-wise report uses the filing sense —
// value excluding tax — and says so on screen.)
//
// A bill belongs to the FBR report when its stored tax_authority
// label is 'FBR', and to the PRA report when it is 'PRA' (the label
// is snapshotted at sale time from System Configuration). PRA is
// the Punjab authority for sales tax on SERVICES; a cash & carry
// sells goods, so the PRA report states that plainly and will
// normally be empty unless the shop's authority label is set to PRA.

export const TAX_REPORT_AUTHORITIES = ["FBR", "PRA"] as const;
export type TaxReportAuthority = (typeof TAX_REPORT_AUTHORITIES)[number];

export function isTaxReportAuthority(
  value: unknown,
): value is TaxReportAuthority {
  return value === "FBR" || value === "PRA";
}

export const TAX_REPORT_TITLES: Record<TaxReportAuthority, string> = {
  FBR: "FBR Sales Tax Report",
  PRA: "PRA Sales Tax Report",
};

export const TAX_REPORT_NOTES: Record<TaxReportAuthority, string> = {
  FBR:
    "Invoice-wise sales tax record for FBR filing, from the tax stored on each completed bill. " +
    "Not connected to FBR — nothing here was sent to FBR, and no FBR invoice number or QR is produced. " +
    "File with FBR yourself from these figures until FBR credentials are connected.",
  PRA:
    "Invoice-wise sales tax record for PRA (Punjab Revenue Authority) filing, from the tax stored on each completed bill. " +
    "PRA covers sales tax on services in Punjab; this shop sells goods, so this report only carries bills whose tax authority was set to PRA in System Configuration. " +
    "Not connected to PRA — nothing here was sent to PRA. File with PRA yourself from these figures until PRA credentials are connected.",
};

/** Exact status pill wording, shared by Settings and the reports. */
export const TAX_NOT_CONNECTED_PILL = "Not connected — credentials needed";

/**
 * What the owner must provide before either authority can be
 * connected live. Plain English, shown in Settings and reported
 * to the owner — never guessed or filled in by the system.
 */
export const TAX_OWNER_OWED: readonly string[] = [
  "Business NTN (National Tax Number)",
  "STRN (Sales Tax Registration Number)",
  "Registered business name and address, exactly as on the tax registration",
  "FBR Digital Invoicing registration and its API token / credentials (sandbox first, then production)",
  "FBR POS ID for this shop (and each branch, if FBR issues one per branch)",
  "For PRA: PRA registration number and PRA POS / API credentials, if the shop must file services tax with PRA",
];

export type TaxBillFilter = "all" | "taxed" | "untaxed";

export function isTaxBillFilter(value: unknown): value is TaxBillFilter {
  return value === "all" || value === "taxed" || value === "untaxed";
}

export interface TaxReportRow {
  sale_id: string;
  /** Shop bill reference (same ref the receipt prints) — NOT an
   *  FBR invoice number; none exists until FBR is connected. */
  invoice_no: string;
  /** ISO timestamp the bill was made. */
  invoice_at: string;
  buyer_name: string | null;
  /** Buyer NTN/CNIC — not captured at the counter today, so this
   *  is always null and shown honestly as "Not captured". */
  buyer_tax_id: string | null;
  branch_id: string | null;
  branch_name: string | null;
  cashier_name: string | null;
  payment_method: string;
  payment_label: string;
  /** Value excluding tax (total − stored tax), paisa. */
  taxable_paisa: number;
  tax_rate_percent: number;
  tax_inclusive: boolean;
  tax_paisa: number;
  total_paisa: number;
}

export interface TaxReportTotals {
  bills: number;
  taxed_bills: number;
  untaxed_bills: number;
  taxable_paisa: number;
  tax_paisa: number;
  total_paisa: number;
}

export function emptyTaxReportTotals(): TaxReportTotals {
  return {
    bills: 0,
    taxed_bills: 0,
    untaxed_bills: 0,
    taxable_paisa: 0,
    tax_paisa: 0,
    total_paisa: 0,
  };
}

/** Totals over a row set — the export and the tests share this. */
export function summarizeTaxReportRows(
  rows: readonly TaxReportRow[],
): TaxReportTotals {
  const t = emptyTaxReportTotals();
  for (const r of rows) {
    t.bills += 1;
    if (r.tax_paisa > 0) t.taxed_bills += 1;
    else t.untaxed_bills += 1;
    t.taxable_paisa += r.taxable_paisa;
    t.tax_paisa += r.tax_paisa;
    t.total_paisa += r.total_paisa;
  }
  return t;
}

/** Filing-sense taxable value from the stored bill figures. */
export function taxableValuePaisa(totalPaisa: number, taxPaisa: number): number {
  return Math.max(Math.trunc(totalPaisa) - Math.trunc(taxPaisa), 0);
}

const PAYMENT_LABELS: Record<string, string> = {
  cash: "Cash",
  card: "Card",
  credit: "Credit",
  split: "Split",
  bank: "Bank",
  wallet: "Wallet",
};

export function taxPaymentLabel(method: string): string {
  return PAYMENT_LABELS[method] ?? method;
}

/** Shape one stored sale row (DB side passes raw values) into the
 *  report row both the screen and the export render. */
export function shapeTaxReportRow(raw: {
  sale_id: string;
  invoice_no: string;
  invoice_at: string;
  buyer_name: string | null;
  branch_id: string | null;
  branch_name: string | null;
  cashier_name: string | null;
  payment_method: string;
  tax_rate_percent: number | string;
  tax_inclusive: boolean;
  tax_paisa: number | string;
  total_paisa: number | string;
}): TaxReportRow {
  const tax = Math.trunc(Number(raw.tax_paisa) || 0);
  const total = Math.trunc(Number(raw.total_paisa) || 0);
  return {
    sale_id: raw.sale_id,
    invoice_no: raw.invoice_no,
    invoice_at: raw.invoice_at,
    buyer_name: raw.buyer_name,
    buyer_tax_id: null,
    branch_id: raw.branch_id,
    branch_name: raw.branch_name,
    cashier_name: raw.cashier_name,
    payment_method: raw.payment_method,
    payment_label: taxPaymentLabel(raw.payment_method),
    taxable_paisa: taxableValuePaisa(total, tax),
    tax_rate_percent: Number(raw.tax_rate_percent) || 0,
    tax_inclusive: raw.tax_inclusive === true,
    tax_paisa: tax,
    total_paisa: total,
  };
}

// ---------------------------------------------------------------------------
// Readiness checklist — which registration details are still missing.
// "Ready" here only means the details are recorded; connecting live
// still needs the authority credentials (TAX_OWNER_OWED) and a
// credentialled build. Nothing in this state sends anything.
// ---------------------------------------------------------------------------

export interface TaxReadinessInput {
  ntn: string | null;
  strn: string | null;
  tax_business_name: string | null;
  tax_business_address: string | null;
  fbr_pos_id: string | null;
  pra_registration_no: string | null;
}

export interface TaxReadinessItem {
  key: string;
  label: string;
  done: boolean;
}

export function taxReadinessChecklist(
  s: TaxReadinessInput,
): TaxReadinessItem[] {
  const has = (v: string | null) => typeof v === "string" && v.trim() !== "";
  return [
    { key: "ntn", label: "Business NTN saved", done: has(s.ntn) },
    { key: "strn", label: "STRN saved", done: has(s.strn) },
    {
      key: "business_name",
      label: "Registered business name saved",
      done: has(s.tax_business_name),
    },
    {
      key: "business_address",
      label: "Registered business address saved",
      done: has(s.tax_business_address),
    },
    { key: "fbr_pos_id", label: "FBR POS ID saved", done: has(s.fbr_pos_id) },
    {
      key: "pra_registration_no",
      label: "PRA registration number saved (only if PRA filing applies)",
      done: has(s.pra_registration_no),
    },
    {
      key: "credentials",
      label: "FBR Digital Invoicing token / credentials — not connected yet",
      done: false,
    },
  ];
}
