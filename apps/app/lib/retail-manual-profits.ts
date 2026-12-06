// Retail Manual Profits — pure shaping + input validation (Phase 5,
// Xona parity). No DB, no server imports, so
// lib/retail-manual-profits.test.ts can cover it directly.
//
// Xona's Manual Profits is a hand-entered profit record list: profit
// the till did not capture (a side sale, a cash adjustment the owner
// counts as profit). It is deliberately NOT derived from sales — it
// is the owner's own record — and it never touches the journal or
// the sales totals; it is reported alongside them. Storage is the
// retail_manual_profits table (migration 142); no existing table or
// settings column fits a dated, auditable list, so a minimal new
// table was unavoidable.

export interface ManualProfitRecord {
  id: string;
  /** YYYY-MM-DD, the day the profit belongs to. */
  profit_date: string;
  /** Short source, e.g. "Side sale — counter". */
  source: string;
  note: string | null;
  amount_paisa: number;
  created_by_name: string | null;
  created_at: string;
}

export interface ManualProfitInput {
  profit_date: string;
  source: string;
  note: string | null;
  amount_paisa: number;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_SOURCE_LEN = 120;
const MAX_NOTE_LEN = 500;
/** Largest single manual-profit entry: Rs 10,000,000. */
const MAX_AMOUNT_PAISA = 1_000_000_000;

function isRealDate(s: string): boolean {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/**
 * Validate a POST body. Returns the clean input, or a plain-English
 * error the route turns into a 400 — never a raw code (owner rule).
 */
export function parseManualProfitInput(
  body: unknown,
): { input: ManualProfitInput } | { error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { error: "Send the profit date, source and amount." };
  }
  const b = body as Record<string, unknown>;
  const profitDate = b.profitDate;
  if (typeof profitDate !== "string" || !DATE_RE.test(profitDate) || !isRealDate(profitDate)) {
    return { error: "Profit date must be a real date in YYYY-MM-DD format." };
  }
  const source = typeof b.source === "string" ? b.source.trim() : "";
  if (!source) return { error: "Source is required — say where this profit came from." };
  if (source.length > MAX_SOURCE_LEN) {
    return { error: `Source must be ${MAX_SOURCE_LEN} characters or less.` };
  }
  const noteRaw = b.note;
  const note = typeof noteRaw === "string" ? noteRaw.trim() : "";
  if (note.length > MAX_NOTE_LEN) {
    return { error: `Note must be ${MAX_NOTE_LEN} characters or less.` };
  }
  const amount = b.amountPaisa ?? b.amount;
  let amountPaisa: number | null = null;
  if (typeof amount === "number" && Number.isInteger(amount)) {
    amountPaisa = amount;
  } else if (typeof amount === "string" && /^\d+(\.\d{1,2})?$/.test(amount.trim())) {
    const [whole, frac = ""] = amount.trim().split(".");
    amountPaisa = parseInt(whole, 10) * 100 + parseInt(frac.padEnd(2, "0"), 10);
  }
  if (amountPaisa === null || amountPaisa <= 0) {
    return { error: "Amount must be a positive rupee amount." };
  }
  if (amountPaisa > MAX_AMOUNT_PAISA) {
    return { error: "Amount is too large for a single manual-profit entry." };
  }
  return {
    input: {
      profit_date: profitDate,
      source,
      note: note || null,
      amount_paisa: amountPaisa,
    },
  };
}

/** Count + total for a record list (the totals row on screen/export). */
export function manualProfitTotals(
  records: readonly ManualProfitRecord[],
): { count: number; total_paisa: number } {
  return {
    count: records.length,
    total_paisa: records.reduce((s, r) => s + r.amount_paisa, 0),
  };
}
