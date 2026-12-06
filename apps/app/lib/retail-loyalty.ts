// Retail loyalty points — pure math (063, Wave 2 b6).
// No DB, no server imports; the balance is SUM(points) over the
// customer's ledger rows (lib/retail-loyalty-store.ts reads them).
//
// Rules:
//   * Earn: floor(paidPaisa / 10000) × pointsPer100Rs — one point
//     unit per full Rs 100 of the amount paid AFTER redemption.
//   * Redeem: whole points only; value = points × paisaPerPoint,
//     never more than the amount due (the caller caps the points).
//   * A redeem row stores points as a negative number; an earn or a
//     positive adjustment stores positive points.

export function pointsEarnedFor(paidPaisa: number, pointsPer100Rs: number): number {
  if (paidPaisa <= 0 || pointsPer100Rs <= 0) return 0;
  return Math.floor(paidPaisa / 10_000) * pointsPer100Rs;
}

export function redeemValuePaisa(points: number, paisaPerPoint: number): number {
  if (points <= 0 || paisaPerPoint <= 0) return 0;
  return Math.floor(points) * paisaPerPoint;
}

/** Most points that may be redeemed against an amount due: bounded
 *  by the balance and by what the bill can absorb. */
export function maxRedeemablePoints(
  balancePoints: number,
  amountDuePaisa: number,
  paisaPerPoint: number,
): number {
  if (balancePoints <= 0 || amountDuePaisa <= 0 || paisaPerPoint <= 0) return 0;
  return Math.min(Math.floor(balancePoints), Math.floor(amountDuePaisa / paisaPerPoint));
}

export interface LoyaltyTxLike {
  points: number;
}

export function loyaltyBalance(txs: readonly LoyaltyTxLike[]): number {
  return txs.reduce((sum, t) => sum + Number(t.points), 0);
}

/** Validate a requested redemption against balance + amount due.
 *  Returns the points and paisa to apply, or an error string. */
export function planRedemption(args: {
  requestedPoints: number;
  balancePoints: number;
  amountDuePaisa: number;
  paisaPerPoint: number;
}): { points: number; paisa: number } | { error: string } {
  const { requestedPoints } = args;
  if (!Number.isInteger(requestedPoints) || requestedPoints <= 0) {
    return { error: "Redeem points must be a whole number above 0" };
  }
  if (requestedPoints > args.balancePoints) {
    return { error: "Redeem points exceed the customer's points balance" };
  }
  const max = maxRedeemablePoints(args.balancePoints, args.amountDuePaisa, args.paisaPerPoint);
  if (requestedPoints > max) {
    return { error: "Redeem points are worth more than the amount due on this bill" };
  }
  return { points: requestedPoints, paisa: redeemValuePaisa(requestedPoints, args.paisaPerPoint) };
}
