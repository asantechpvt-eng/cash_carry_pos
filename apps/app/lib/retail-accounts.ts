// Retail Accounts (owner Dec 9, 2026: Nimbus-style Accounts menu —
// Account Transactions / Account Heads / Customer Receipt /
// Supplier Payment, "ham asa krna hai yrrr or funtionality b").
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
  return { entryDate, memo, branchId, lines, totalPaisa: dr };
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
