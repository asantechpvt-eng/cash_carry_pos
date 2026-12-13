// Retail Accounts (owner Dec 9, 2026: Nimbus-style Accounts menu —
// Account Transactions / Account Heads. Receipt/payment tabs
// removed Dec 9, 2026 — they doubled the ledgers).
//
// Pure rules only (client-safe): voucher validation, head types,
// balance sign convention, CSV shaping. DB access lives in
// lib/retail-accounts-store.ts over the SAME journal every other
// posting writes (lib/accounting.ts) — one hisaab, no parallel
// books. Retail counter sales are not journal-posted (A-01 reads
// sales directly), so head balances here are JOURNAL balances and
// the screens say so; nothing is faked.

export const ACCOUNT_HEAD_TYPES = [
  "asset",
  "liability",
  "income",
  "expense",
  "equity",
] as const;
export type AccountHeadType = (typeof ACCOUNT_HEAD_TYPES)[number];

export const ACCOUNT_HEAD_TYPE_LABELS: Record<AccountHeadType, string> = {
  asset: "Asset",
  liability: "Liability",
  income: "Income",
  expense: "Expense",
  equity: "Equity",
};

export function isAccountHeadType(v: unknown): v is AccountHeadType {
  return (
    typeof v === "string" &&
    (ACCOUNT_HEAD_TYPES as readonly string[]).includes(v)
  );
}

/**
 * Next free expense-head code (owner Dec 12, 2026 — till Expense
 * popup head-create error): the popup only sees expense heads, so
 * it picks max(expense 6000s)+1 — on live that is 6100, already
 * taken by a liability head (XYZ), so every create failed 409
 * "Account code 6100 already exists". The server must allocate
 * against ALL account codes: the first free code from `wanted`
 * up to 6999, or null when the whole 6000–6999 range is full.
 */
export function nextFreeExpenseHeadCode(
  wantedCode: string,
  takenCodes: string[],
): string | null {
  const wanted = Number(wantedCode);
  if (!Number.isInteger(wanted) || wanted < 6000 || wanted > 6999) {
    return null;
  }
  const taken = new Set(
    takenCodes
      .map((c) => Number(c))
      .filter((n) => Number.isInteger(n)),
  );
  for (let code = wanted; code <= 6999; code++) {
    if (!taken.has(code)) return String(code);
  }
  return null;
}

/** Normal balance side: assets/expenses grow on debit, the rest on
 *  credit. Balance shown = movement in the normal direction. */
export function headBalancePaisa(
  type: string,
  debitPaisa: number,
  creditPaisa: number,
  isContra = false,
): number {
  const debitNormal = type === "asset" || type === "expense";
  const normal = debitNormal !== isContra;
  return normal ? debitPaisa - creditPaisa : creditPaisa - debitPaisa;
}

export interface VoucherLineInput {
  accountId: string;
  debitPaisa: number;
  creditPaisa: number;
}

export interface ParsedVoucher {
  entryDate: string;
  memo: string | null;
  branchId: string | null;
  /** (228) Named bank for a cash→bank voucher (Dr Bank / Cr Cash). */
  bankId: string | null;
  lines: VoucherLineInput[];
  totalPaisa: number;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function rupeesToPaisa(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) {
    return Math.round(v * 100);
  }
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v.replace(/,/g, ""));
    if (Number.isFinite(n)) return Math.round(n * 100);
  }
  return null;
}

/** Parse a manual journal voucher body. Balanced Dr = Cr is the
 *  whole point: an unbalanced voucher is refused here with a plain
 *  message (the DB trigger would refuse it anyway). */
export function parseVoucherBody(
  body: Record<string, unknown>,
  today: string,
): ParsedVoucher | { error: string } {
  const entryDate =
    typeof body.entryDate === "string" && body.entryDate
      ? body.entryDate
      : typeof body.date === "string" && body.date
        ? body.date
        : today;
  if (!DATE_RE.test(entryDate)) return { error: "Date must be YYYY-MM-DD" };
  if (entryDate > today) return { error: "Date cannot be in the future" };
  const memo =
    typeof body.memo === "string" && body.memo.trim()
      ? body.memo.trim().slice(0, 500)
      : null;
  const branchRaw = body.branchId ?? body.branch_id;
  let branchId: string | null = null;
  if (branchRaw !== undefined && branchRaw !== null && branchRaw !== "") {
    if (typeof branchRaw !== "string" || !UUID_RE.test(branchRaw)) {
      return { error: "branchId must be a valid id" };
    }
    branchId = branchRaw;
  }
  const bankRaw = body.bankId ?? body.bank_id;
  let bankId: string | null = null;
  if (bankRaw !== undefined && bankRaw !== null && bankRaw !== "") {
    if (typeof bankRaw !== "string" || !UUID_RE.test(bankRaw)) {
      return { error: "bankId must be a valid id" };
    }
    bankId = bankRaw;
  }
  if (!Array.isArray(body.lines) || body.lines.length < 2) {
    return { error: "A voucher needs at least two lines" };
  }
  const lines: VoucherLineInput[] = [];
  for (const raw of body.lines as Record<string, unknown>[]) {
    const accountId = raw?.accountId ?? raw?.account_id;
    if (typeof accountId !== "string" || !UUID_RE.test(accountId)) {
      return { error: "Every line needs an account head" };
    }
    const debit =
      raw.debitPaisa !== undefined
        ? Number(raw.debitPaisa)
        : (rupeesToPaisa(raw.debit) ?? 0);
    const credit =
      raw.creditPaisa !== undefined
        ? Number(raw.creditPaisa)
        : (rupeesToPaisa(raw.credit) ?? 0);
    if (
      !Number.isInteger(debit) ||
      !Number.isInteger(credit) ||
      debit < 0 ||
      credit < 0 ||
      (debit > 0 && credit > 0) ||
      (debit === 0 && credit === 0)
    ) {
      return {
        error: "Every line needs a debit or a credit amount (not both)",
      };
    }
    lines.push({ accountId, debitPaisa: debit, creditPaisa: credit });
  }
  const dr = lines.reduce((a, l) => a + l.debitPaisa, 0);
  const cr = lines.reduce((a, l) => a + l.creditPaisa, 0);
  if (dr !== cr || dr === 0) {
    return {
      error: `Voucher does not balance — debit Rs ${(dr / 100).toLocaleString("en-PK")} vs credit Rs ${(cr / 100).toLocaleString("en-PK")}. Both sides must be equal.`,
    };
  }
  return { entryDate, memo, branchId, bankId, lines, totalPaisa: dr };
}

export interface ParsedHead {
  code: string;
  name: string;
  type: AccountHeadType;
  openingPaisa: number;
}

export function parseHeadBody(
  body: Record<string, unknown>,
): ParsedHead | { error: string } {
  const code = typeof body.code === "string" ? body.code.trim() : "";
  if (!/^[0-9A-Za-z-]{1,20}$/.test(code)) {
    return { error: "Code is required (letters/numbers, up to 20)" };
  }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 120) {
    return { error: "Name is required (up to 120 characters)" };
  }
  if (!isAccountHeadType(body.type)) {
    return { error: "Type must be Asset, Liability, Income, Expense or Equity" };
  }
  const opening =
    body.openingPaisa !== undefined
      ? Number(body.openingPaisa)
      : (rupeesToPaisa(body.opening) ?? 0);
  if (!Number.isInteger(opening) || opening < 0) {
    return { error: "Opening balance cannot be negative" };
  }
  return { code, name, type: body.type, openingPaisa: opening };
}

/** Opening balance journal direction: debit-normal heads open on
 *  debit against Owner's Equity; credit-normal on credit. */
export function openingLineSides(
  type: AccountHeadType,
  openingPaisa: number,
): { headDebit: number; headCredit: number } {
  const debitNormal = type === "asset" || type === "expense";
  return debitNormal
    ? { headDebit: openingPaisa, headCredit: 0 }
    : { headDebit: 0, headCredit: openingPaisa };
}

export function csvEscape(v: string | number | null | undefined): string {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(
  headers: string[],
  rows: (string | number | null | undefined)[][],
): string {
  return [
    headers.map(csvEscape).join(","),
    ...rows.map((r) => r.map(csvEscape).join(",")),
  ].join("\n");
}

export const SOURCE_LABELS: Record<string, string> = {
  sale_day: "Day Posting",
  expense: "Expense",
  settlement: "Settlement",
  cogs: "COGS",
  manual: "Manual Voucher",
  khata: "Customer Receipt",
  reversal: "Reversal",
  payroll: "Payroll",
  supplier_payment: "Supplier Payment",
  cash_variance: "Cash Short/Extra",
};

// (owner Dec 9, 2026 ~19:37 PKT: "idr mjy to nzr ni arahi account
// transaction or na e idr filter lga hua today, yesterday, weekly,
// monthly, yearly etc") — Account Transactions gets the same date
// chips as the ledgers, default Today, and every entry shows its
// real source + payment method word instead of a bare "Manual
// Voucher" (ledger postings all carry source "manual" in the
// journal; the memo + money head say where they really came from).

export type AccountsRange =
  | "today" | "yesterday" | "last-7-days" | "this-month"
  | "this-year" | "last-year" | "all-time" | "custom";

function shiftIsoDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Inclusive from/to (YYYY-MM-DD) for a chip against Karachi today.
 *  All Time = no bounds (null). Custom passes the picked dates. */
export function accountsRangeBounds(
  range: AccountsRange,
  today: string,
  custom?: { from: string; to: string },
): { from: string | null; to: string | null } {
  switch (range) {
    case "today": return { from: today, to: today };
    case "yesterday": { const y = shiftIsoDays(today, -1); return { from: y, to: y }; }
    case "last-7-days": return { from: shiftIsoDays(today, -6), to: today };
    case "this-month": return { from: `${today.slice(0, 8)}01`, to: today };
    case "this-year": return { from: `${today.slice(0, 5)}01-01`, to: today };
    case "last-year": {
      const y = Number(today.slice(0, 4)) - 1;
      return { from: `${y}-01-01`, to: `${y}-12-31` };
    }
    case "all-time": return { from: null, to: null };
    case "custom": return { from: custom?.from || null, to: custom?.to || null };
  }
}

/** Display-only rename for historical journal memos (owner Dec 13,
 *  2026: "H-Office" tab is now "Head Office"). Stored memos are
 *  never rewritten; old entries simply show the new name. */
export function displayMemo(memo: string | null): string | null {
  if (memo === null) return null;
  return memo.replaceAll("H-Office", "Head Office");
}

export interface EntryDisplayLine { account_code: string }
export interface EntryDisplay {
  /** Plain source the owner recognises: Supplier/Vendor, etc. */
  sourceLabel: string;
  /** Payment method word when the entry moves money, else null. */
  methodLabel: string | null;
}

/** Real source + method for one journal entry. Memo prefixes carry
 *  the origin (ledger postings), the money head carries the method
 *  for older entries whose memo has no method suffix. */
export function entryDisplay(
  source: string,
  memo: string | null,
  lines: EntryDisplayLine[],
): EntryDisplay {
  const m = (memo ?? "").trim();
  let sourceLabel = SOURCE_LABELS[source] ?? source;
  if (/^supplier payment\b/i.test(m)) sourceLabel = "Supplier/Vendor";
  else if (/^customer (payment received|receipt)\b/i.test(m)) sourceLabel = "Customer";
  else if (/^cash (extra|shortage|short)\b/i.test(m)) sourceLabel = "Shift Close";
  else if (/^bank deposit\b/i.test(m)) sourceLabel = "Bank Deposit";
  else if (source === "expense") sourceLabel = "Expense";
  else if (source === "payroll") sourceLabel = "Payroll";
  else if (source === "khata") sourceLabel = "Customer";

  let methodLabel: string | null = null;
  const suffix = m.match(/\((Card|Bank Transfer|Cheque|JazzCash|EasyPaisa|Cash)(?:\s*—\s*([^)]+))?\)\s*$/);
  if (suffix) {
    methodLabel = suffix[2] ? `${suffix[1]} — ${suffix[2]}` : suffix[1];
  } else if (sourceLabel === "Supplier/Vendor" || sourceLabel === "Customer") {
    const codes = lines.map((l) => l.account_code);
    if (codes.includes("1010")) methodLabel = "Card";
    else if (codes.includes("1040")) methodLabel = "Bank Transfer";
    else if (codes.includes("1000")) methodLabel = "Cash";
  }
  return { sourceLabel, methodLabel };
}
