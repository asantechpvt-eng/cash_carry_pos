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

/** Which balance row(s) a payment out of a bank/card channel is
 *  checked against (owner Dec 24, 2026 — card expense par
 *  "Balance: Rs 0" aa raha tha card mein payment honay ke
 *  bawajood). Two traps are pinned here:
 *   1. The match must be bank AND channel together. One bank can
 *      carry a bank-channel row AND a card-channel row, and
 *      fetchBankBalances sorts "bank" before "card" — a find on
 *      bank_id alone read the Card Bank's BANK row (Rs 0) and
 *      refused a card expense the card balance covered.
 *   2. With no bank named, the check is the whole channel total,
 *      not only the unassigned (bank_id null) row — card money
 *      recorded under the Card Bank's own id is still card money.
 *  Pure: pinned by tests. */
export function pickChannelBalance(
  balances: readonly {
    bank_id: string | null;
    bank_name: string;
    channel: "card" | "bank";
    balance_paisa: number;
  }[],
  bankId: string | null,
  channel: "bank" | "card",
): { balancePaisa: number; bankName: string | null } {
  if (bankId) {
    const row = balances.find(
      (b) => b.bank_id === bankId && b.channel === channel,
    );
    return { balancePaisa: row?.balance_paisa ?? 0, bankName: row?.bank_name ?? null };
  }
  const rows = balances.filter((b) => b.channel === channel);
  return {
    balancePaisa: rows.reduce((sum, b) => sum + b.balance_paisa, 0),
    bankName: rows.find((b) => b.bank_name)?.bank_name ?? null,
  };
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
  const picked = pickChannelBalance(balances, args.bankId, args.channel);
  const balancePaisa = picked.balancePaisa;
  const bankName = picked.bankName
    ? `The bank account ${picked.bankName}`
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
