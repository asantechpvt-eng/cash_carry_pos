/**
 * COGS posting split (055) — the pure seam between the COGS figure and
 * the accounting day posting's journal lines.
 *
 * Deliberately dependency-free (no DB, no "@/lib/api") so the plain
 * node test runner can import it directly, exactly like
 * lib/inventory-custom.ts. lib/accounting.ts postDay() builds its COGS
 * lines ONLY through here.
 *
 * The rule: a day's COGS has two portions with two different credits.
 *   - the STOCK portion (from the stock ledger) credits Inventory —
 *     the cost was capitalised as stock and now leaves the shelf;
 *   - the OTHER portion (recipe "Other" lines, 054/055 — masala, coal,
 *     packaging: real dish costs that were never stock) credits the
 *     dedicated non-stock clearing account, Recipe Consumables.
 * The DEBIT is always the one COGS account for the TOTAL, so the
 * journal's COGS balance == cogsReport().cogs_paisa by construction,
 * on normal days and on refund-heavy (negative) days alike.
 *
 * Signs: a portion is positive on a sale-heavy day, negative when the
 * day's reversals outweigh its charges. Each account's line flips with
 * its own portion's sign, and because total = stock + other the entry
 * balances for every sign combination. Zero lines are returned as
 * zero lines; the journal writer drops them (a no-Other day therefore
 * posts byte-identically to the pre-055 entries).
 */

export interface CogsPostingCodes {
  cogs: string;
  inventory: string;
  recipeConsumables: string;
}

export interface CogsPostingLine {
  code: string;
  debit: number;
  credit: number;
}

export function cogsPostingLines(
  codes: CogsPostingCodes,
  stockPaisa: number,
  otherPaisa: number,
): CogsPostingLine[] {
  const total = stockPaisa + otherPaisa;
  return [
    // COGS carries the total: debit on a normal day, credit when the
    // day's refunds outweigh its sales.
    { code: codes.cogs, debit: Math.max(total, 0), credit: Math.max(-total, 0) },
    // Inventory is credited by the stock portion only — it flips to a
    // debit on a refund-heavy day, exactly as pre-055.
    { code: codes.inventory, debit: Math.max(-stockPaisa, 0), credit: Math.max(stockPaisa, 0) },
    // Recipe Consumables (Non-Stock) is credited by the Other portion
    // only — this cost was never on the shelf, so Inventory never sees
    // it; it flips symmetrically on a refund-heavy day.
    {
      code: codes.recipeConsumables,
      debit: Math.max(-otherPaisa, 0),
      credit: Math.max(otherPaisa, 0),
    },
  ];
}
