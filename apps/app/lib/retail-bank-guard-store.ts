// Bank balance guard (owner Dec 23, 2026 — the fourth of
// the four limits he approved together: drawer, Head
// Office, bank, credit limit). A payment out of a bank
// (supplier payment by Bank Transfer / Cheque / Card, an
// expense paid from a bank or the Card Bank, a Head Office
// payment by bank) may not exceed that bank's balance —
// the same all-time in − out figure fetchBankBalances
// shows on the bank screens and A-21/A-27 read, so the
// block and the screens can never disagree. Money IN to a
// bank is never blocked. `alreadyCountedPaisa` is for
// edits: the old amount is already inside the out total,
// so it is added back before comparing the new amount.
import type { PoolClient } from "pg";
import { fetchBankBalances } from "@/lib/retail-money-movement-store";

/** Pure decision behind bankBalanceError (pinned by tests). */
export function bankShortDecision(args: {
  amountPaisa: number;
  balancePaisa: number;
  bankName: string;
  alreadyCountedPaisa?: number;
}): string | null {
  const available = args.balancePaisa + (args.alreadyCountedPaisa ?? 0);
  if (args.amountPaisa <= 0 || args.amountPaisa <= available) return null;
  return `${args.bankName} does not have this much money. Balance: Rs ${(Math.max(available, 0) / 100).toLocaleString("en-PK", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}.`;
}

export async function bankBalanceError(
  client: PoolClient,
  args: {
    bankId: string | null;
    channel: "bank" | "card";
    amountPaisa: number;
    alreadyCountedPaisa?: number;
  },
): Promise<string | null> {
  const balances = await fetchBankBalances(client);
  const row = args.bankId
    ? balances.find((b) => b.bank_id === args.bankId)
    : balances.find((b) => b.channel === args.channel && b.bank_id === null);
  const balancePaisa = row?.balance_paisa ?? 0;
  const bankName = row?.bank_name
    ? `The bank account ${row.bank_name}`
    : args.channel === "card"
      ? "The Card Bank"
      : "This bank";
  return bankShortDecision({
    amountPaisa: args.amountPaisa,
    balancePaisa,
    bankName,
    alreadyCountedPaisa: args.alreadyCountedPaisa,
  });
}
