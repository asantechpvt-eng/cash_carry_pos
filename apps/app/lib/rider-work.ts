// Rider work view — pure permission + aggregation helpers
// (051 staff build; owner addition Oct 19 2026: "hmara rider member
// hon — un k b aisy hi features hon jaisy staff k, but un k kaam k
// according").
//
// The rider is a FULL staff member (profile, device id, My
// Attendance, My Advances — all shared), plus a work block fitted
// to the job: deliveries, fees earned, COD cash, settlement status.
// Every figure comes from the canonical delivery math
// (lib/delivery.ts computeRiderDay + the immutable rider_settlements
// snapshots) — this module only decides WHO may see it and how a
// period of days adds up. A settled day is history: its snapshot
// figures are displayed, never recomputed or edited here.

/**
 * Who may view a rider's work block:
 *  - the rider themself → yes (self-scoped, the proven rider-privacy
 *    rule: a rider sees ZERO of another rider's data);
 *  - owner / manager (supervisor) → yes: dispatch and settlement
 *    are their floor work (this is operational data — deliveries,
 *    fees, COD — NOT salary; the rider's salary and advances keep
 *    their own stricter gates);
 *  - everyone else → no.
 */
export function canViewRiderWork(
  role: string | null | undefined,
  viewerUserId: string,
  targetUserId: string,
): boolean {
  if (viewerUserId === targetUserId) return true;
  return role === "owner" || role === "supervisor";
}

export interface RiderWorkDay {
  trading_day: string;
  branch_name: string | null;
  delivered_count: number;
  cod_cash_paisa: number;
  fees_earned_paisa: number;
  net_payable_paisa: number;
  /** True once the day has an immutable settlement snapshot. */
  settled: boolean;
}

export interface RiderWorkSummary {
  deliveries: number;
  fees_earned_paisa: number;
  cod_collected_paisa: number;
  /** COD cash from days not yet settled — physically still in the
   *  rider's hand. */
  cod_in_hand_paisa: number;
  /** What the rider hands over for the unsettled days
   *  (COD − fees across those days; negative = the house owes him). */
  net_to_settle_paisa: number;
  settled_days: number;
  pending_days: number;
}

export function summarizeRiderDays(days: RiderWorkDay[]): RiderWorkSummary {
  const s: RiderWorkSummary = {
    deliveries: 0,
    fees_earned_paisa: 0,
    cod_collected_paisa: 0,
    cod_in_hand_paisa: 0,
    net_to_settle_paisa: 0,
    settled_days: 0,
    pending_days: 0,
  };
  for (const d of days) {
    s.deliveries += d.delivered_count;
    s.fees_earned_paisa += d.fees_earned_paisa;
    s.cod_collected_paisa += d.cod_cash_paisa;
    if (d.settled) {
      s.settled_days += 1;
    } else {
      s.pending_days += 1;
      s.cod_in_hand_paisa += d.cod_cash_paisa;
      s.net_to_settle_paisa += d.net_payable_paisa;
    }
  }
  return s;
}
