// Retail split payment (Dec 3, 2026 — owner: "split payement b
// customer m bill m clear likha ho k kasy split hui h or ledger
// waly m b k kitni payement split ki card or cash m kitni" +
// "split ka popup ni chahye split udr e side cart m set kr k pay
// kr skyn").
//
// One place for the split's pure rules, shared by the counter
// rail, the sale API, the slip shapers, the ledger and the
// reports:
//   * the rail split: the cashier types an amount per tender in
//     the side rail; the nonzero tenders are the legs; the legs
//     must sum EXACTLY to the net payable (change is always 0 on
//     a split — the cash leg is the exact cash portion);
//   * a Credit leg is allowed (the old modal split forbade it):
//     it needs an attached customer and the bill's "Allowed"
//     tick, and it posts to the khata server-side under the
//     same limit + supervisor-PIN rules as a credit sale;
//   * stored legs (retail_sales.split_legs JSONB, 175) parse
//     defensively — the JSONB keys are camelCase
//     ({method, amountPaisa, paymentBankId?}) because the create
//     path stringifies the SplitLeg objects as-is.
//
// Money is integer paisa everywhere.

import type { PaymentMethod, SplitLeg } from "./retail-sale.ts";
import {
  counterTenderToSaleMethod,
  COUNTER_TENDER_LABELS,
  type CounterTender,
} from "./retail-counter-payments.ts";

/** Plain label for a stored sale method (slip / ledger / reports). */
export function saleMethodDisplayLabel(method: string): string {
  switch (method) {
    case "cash":
      return "Cash";
    case "card":
      return "Card";
    case "bank_transfer":
      return "Bank Transfer";
    case "cash_on_delivery":
      return "COD";
    case "jazzcash":
      return "JazzCash";
    case "easypaisa":
      return "EasyPaisa";
    case "credit":
      return "Credit";
    case "split":
      return "Split";
    default:
      return method;
  }
}

/** Parse the stored split_legs JSONB (or a POST-response copy of
 *  it) into clean legs. Anything malformed reads as no legs —
 *  a legacy split sale (pre-175) has none and keeps today's
 *  single-line display. Accepts both the camelCase keys the
 *  create path stores and snake_case, defensively. */
export function splitLegsFromStored(raw: unknown): SplitLeg[] {
  if (!Array.isArray(raw)) return [];
  const legs: SplitLeg[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    const method = typeof r.method === "string" ? r.method : null;
    const amountRaw = r.amountPaisa ?? r.amount_paisa;
    const amountPaisa =
      typeof amountRaw === "number"
        ? amountRaw
        : typeof amountRaw === "string"
          ? Number(amountRaw)
          : NaN;
    if (!method || !Number.isFinite(amountPaisa) || amountPaisa <= 0) {
      continue;
    }
    const bankRaw = r.paymentBankId ?? r.payment_bank_id;
    legs.push({
      method: method as PaymentMethod,
      amountPaisa: Math.trunc(amountPaisa),
      paymentBankId: typeof bankRaw === "string" ? bankRaw : null,
    });
  }
  return legs;
}

/** The credit portion of a split (0 when no leg is credit). */
export function splitCreditPaisa(legs: readonly SplitLeg[]): number {
  return legs
    .filter((l) => l.method === "credit")
    .reduce((s, l) => s + l.amountPaisa, 0);
}

/** Money actually handed over on a split: every leg except the
 *  credit leg (that part is khata, never in hand). */
export function splitGivenPaisa(legs: readonly SplitLeg[]): number {
  return legs
    .filter((l) => l.method !== "credit")
    .reduce((s, l) => s + l.amountPaisa, 0);
}

/** "Cash Rs 1,000 · Card Rs 500" — the one-line breakdown the
 *  ledger, sale lists and reports print under a split bill.
 *  The caller passes its money formatter (formatPaisa) so this
 *  module stays formatting-agnostic. */
export function splitBreakdownText(
  legs: readonly { method: string; amountPaisa: number }[],
  format: (paisa: number) => string,
): string {
  return legs
    .map((l) => `${saleMethodDisplayLabel(l.method)} ${format(l.amountPaisa)}`)
    .join(" · ");
}

// ---------------------------------------------------------------------------
// Rail split validation — the side-rail split section's Complete
// rule (replaces the old modal's two-leg validateSplitPayment).
// ---------------------------------------------------------------------------

export interface RailSplitInput {
  hasLines: boolean;
  /** The net payable the legs must settle (after returns). */
  totalPaisa: number;
  /** Typed amount per tender in paisa; null/absent/0 = no leg. */
  amounts: Partial<Record<CounterTender, number | null>>;
  /** Bank per banked tender (card / bank transfer), when picked. */
  banks?: Partial<Record<CounterTender, string | null>>;
  /** The tenders the shop offers right now (settings-gated). */
  enabledMethods: readonly CounterTender[];
  hasCustomer: boolean;
  /** The bill's "Allowed" tick — a Credit leg needs it (the
   *  per-bill credit gate, Dec 3). */
  creditAllowed: boolean;
  busy: boolean;
}

export type RailSplitValidation =
  | {
      ok: true;
      legs: SplitLeg[];
      /** Money in hand (all legs except credit). */
      givenPaisa: number;
      /** The khata portion (0 unless a Credit leg rides). */
      creditPaisa: number;
      /** Sum of the typed legs (== totalPaisa when ok). */
      legsTotalPaisa: number;
    }
  | { ok: false; error: string; legsTotalPaisa: number };

/** Sum of the typed rail amounts (for the live Remaining line). */
export function railSplitTypedTotalPaisa(
  amounts: Partial<Record<CounterTender, number | null>>,
): number {
  let sum = 0;
  for (const v of Object.values(amounts)) {
    if (typeof v === "number" && Number.isFinite(v) && v > 0) sum += v;
  }
  return sum;
}

/** Whether the rail split may complete, in plain cashier
 *  language. The legs are built in COUNTER_TENDERS order so the
 *  slip and ledger always read Cash first. */
export function validateRailSplit(args: RailSplitInput): RailSplitValidation {
  const legsTotalPaisa = railSplitTypedTotalPaisa(args.amounts);
  if (args.busy) {
    return {
      ok: false,
      error: "Please wait — the sale is already being completed.",
      legsTotalPaisa,
    };
  }
  if (!args.hasLines) {
    return { ok: false, error: "Add at least one item to the bill", legsTotalPaisa };
  }
  if (args.totalPaisa <= 0) {
    return { ok: false, error: "The bill total is not valid", legsTotalPaisa };
  }
  const legs: SplitLeg[] = [];
  for (const tender of args.enabledMethods) {
    const amount = args.amounts[tender];
    if (amount === null || amount === undefined) continue;
    if (!Number.isFinite(amount) || amount < 0 || !Number.isInteger(amount)) {
      return {
        ok: false,
        error: `Enter a valid amount for ${COUNTER_TENDER_LABELS[tender]}`,
        legsTotalPaisa,
      };
    }
    if (amount === 0) continue;
    legs.push({
      method: counterTenderToSaleMethod(tender),
      amountPaisa: amount,
      paymentBankId: args.banks?.[tender] ?? null,
    });
  }
  // An amount typed on a tender the shop does not offer can
  // never settle — refuse plainly instead of dropping it.
  for (const [tender, amount] of Object.entries(args.amounts)) {
    if (
      typeof amount === "number" &&
      amount > 0 &&
      !(args.enabledMethods as readonly string[]).includes(tender)
    ) {
      return {
        ok: false,
        error: "One of the split methods is not switched on for this shop",
        legsTotalPaisa,
      };
    }
  }
  if (legs.length === 0) {
    return {
      ok: false,
      error: "Type the amount for each payment method in the split",
      legsTotalPaisa,
    };
  }
  if (legs.length === 1) {
    return {
      ok: false,
      error:
        "A split needs at least two methods — for one method, close Split and pay with that payment mode",
      legsTotalPaisa,
    };
  }
  const creditPaisa = splitCreditPaisa(legs);
  if (creditPaisa > 0) {
    if (!args.hasCustomer) {
      return {
        ok: false,
        error: "Select a customer first — the Credit part of a split goes on their credit account",
        legsTotalPaisa,
      };
    }
    if (!args.creditAllowed) {
      return {
        ok: false,
        error: "Credit is not allowed on this bill — tick Allowed first",
        legsTotalPaisa,
      };
    }
  }
  if (legsTotalPaisa !== args.totalPaisa) {
    return {
      ok: false,
      error:
        legsTotalPaisa < args.totalPaisa
          ? "The split amounts are less than the bill total — add the remaining amount to a method"
          : "The split amounts are more than the bill total — reduce a method amount",
      legsTotalPaisa,
    };
  }
  return {
    ok: true,
    legs,
    givenPaisa: splitGivenPaisa(legs),
    creditPaisa,
    legsTotalPaisa,
  };
}
