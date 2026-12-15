"use client";

// (Owner Dec 9, 2026: "card ka word b to likh ay na k ye card
// payment h") — every money row names its method in plain words,
// as a badge the eye catches in one glance: "Card", "Bank
// Transfer", "Cash". Never a raw stored value ("card",
// "bank_transfer") and never a bare amount with no method.
import { saleMethodDisplayLabel } from "@/lib/retail-split";

// Contrast contract (owner Dec 15, 2026): the pale *-200 text is
// the DARK-mode tone; globals.css darkens every one of these
// classes in light mode (violet-200 -> #5b21b6, rose-200 ->
// #be123c, ...). Never add a method tone here without its light
// override there, or the pill goes invisible on light panels.
const METHOD_BADGE_CLS: Record<string, string> = {
  card: "border-sky-500/50 bg-sky-500/15 text-sky-200",
  bank_transfer: "border-violet-500/50 bg-violet-500/15 text-violet-200",
  cash: "border-emerald-500/50 bg-emerald-500/15 text-emerald-200",
  cheque: "border-violet-500/50 bg-violet-500/15 text-violet-200",
  credit: "border-amber-500/50 bg-amber-500/15 text-amber-200",
  owner_pocket: "border-rose-500/50 bg-rose-500/15 text-rose-200",
};

export function paymentMethodWord(method: string | null | undefined): string {
  if (!method) return "Cash";
  if (method === "cheque") return "Cheque";
  if (method === "owner_pocket") return "ACC Account";
  return saleMethodDisplayLabel(method);
}

export function PaymentMethodBadge({
  method,
  bankName,
}: {
  method: string | null | undefined;
  bankName?: string | null;
}) {
  const word = paymentMethodWord(method);
  const cls =
    METHOD_BADGE_CLS[method ?? "cash"] ??
    "border-line bg-raised text-ink2";
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <span
        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-bold leading-4 ${cls}`}
      >
        {word}
      </span>
      {bankName ? (
        <span className="text-xs font-semibold text-muted">{bankName}</span>
      ) : null}
    </span>
  );
}
