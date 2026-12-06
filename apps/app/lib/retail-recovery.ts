// Retail salesman recovery follow-up — pure grouping logic
// (064, Wave 2 e5). No DB, no server imports. Input rows are the
// credit-customer summaries (lib/retail-credit-store.ts) extended
// with the assigned salesman; output groups the customers who still
// owe money by salesman, with an unassigned group, so the Credit
// screen can show who is chasing what.

import type { AgingBuckets } from "./retail-credit.ts";

export interface RecoveryCustomer {
  id: string;
  name: string;
  outstanding_paisa: number;
  aging: AgingBuckets;
  last_payment_at: string | null;
  retail_salesman_id: string | null;
  salesman_name: string | null;
}

export type AgeingBucketKey = "current" | "days31to60" | "over60";

/** The OLDEST bucket that still holds money for this customer. */
export function oldestAgeingBucket(aging: AgingBuckets): AgeingBucketKey | null {
  if (aging.over60 > 0) return "over60";
  if (aging.days31to60 > 0) return "days31to60";
  if (aging.days0to30 > 0) return "current";
  return null;
}

export const AGEING_BUCKET_LABELS: Record<AgeingBucketKey, string> = {
  current: "0–30 days",
  days31to60: "31–60 days",
  over60: "Over 60 days",
};

export interface RecoveryGroup {
  salesman_id: string | null;
  salesman_name: string;
  customers: (RecoveryCustomer & { oldest_bucket: AgeingBucketKey | null })[];
  total_outstanding_paisa: number;
}

/**
 * Group customers with outstanding > 0 by assigned salesman.
 * Groups sort by total outstanding descending, with the unassigned
 * group always last (it is the one that needs an owner decision).
 * Customers inside a group sort by outstanding descending.
 */
export function groupRecoveryBySalesman(
  customers: readonly RecoveryCustomer[],
): RecoveryGroup[] {
  const groups = new Map<string, RecoveryGroup>();
  for (const c of customers) {
    if (c.outstanding_paisa <= 0) continue;
    const key = c.retail_salesman_id ?? "__unassigned__";
    let g = groups.get(key);
    if (!g) {
      g = {
        salesman_id: c.retail_salesman_id,
        salesman_name: c.retail_salesman_id ? (c.salesman_name ?? "Salesman") : "Unassigned",
        customers: [],
        total_outstanding_paisa: 0,
      };
      groups.set(key, g);
    }
    g.customers.push({ ...c, oldest_bucket: oldestAgeingBucket(c.aging) });
    g.total_outstanding_paisa += c.outstanding_paisa;
  }
  const out = [...groups.values()];
  for (const g of out) g.customers.sort((a, b) => b.outstanding_paisa - a.outstanding_paisa);
  out.sort((a, b) => {
    if (a.salesman_id === null && b.salesman_id !== null) return 1;
    if (a.salesman_id !== null && b.salesman_id === null) return -1;
    return b.total_outstanding_paisa - a.total_outstanding_paisa;
  });
  return out;
}
