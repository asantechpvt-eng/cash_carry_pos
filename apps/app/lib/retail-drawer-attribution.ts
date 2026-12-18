// Counter drawer attribution (Dec 15, 2026 audit group 2 — money
// tie-out). The bug: a counter's drawer added only ITS OWN cash
// sales but subtracted the WHOLE BRANCH's cash expenses / supplier
// payments (and added the whole branch's customer receipts), so
// every counter was charged for every other counter's money-out,
// My Today read negative while the branch Day Close was positive,
// and a Head Office payment was refused against a phantom-negative
// drawer.
//
// The one definition now:
//   counter drawer = own session float
//                  + own cash sales (split cash leg included)
//                  + own customer cash receipts + own receiving
//                  − own cash expenses − own cash supplier payments
//                  − own Head Office cash out − own safe drops
//                  − own bank deposits
// "Own" for an entry that records a counter (sales, cash movements,
// session float) is that counter. Expenses / supplier payments /
// customer receipts record only their actor (created_by), so they
// belong to the counter that actor was working: the session they
// opened that day, else the single counter they sold from that
// day. An entry whose actor worked no counter that day (owner in
// the office, ambiguous multi-counter actor) is UNATTRIBUTED — it
// is charged to NO counter, and the owner Day Close shows it on
// its own labelled line so branch = Σ counters + unattributed
// ties to the paisa. Pure — no DB, no server imports.

export type DrawerEntryKind =
  | "expense"
  | "supplier_payment"
  | "customer_receipt"
  | "manual_return_refund";

export interface DrawerMoneyEntry {
  kind: DrawerEntryKind;
  /** Positive magnitude in paisa; direction comes from `kind`. */
  amount_paisa: number;
  created_by: string | null;
  /** Actor's role when known. Owner office entries (supplier
   *  payment / customer receipt / expense made from the owner
   *  account) are branch money, never a counter's drawer — even
   *  when the owner also opened that counter's session. */
  created_by_role?: string | null;
  /** Recorded counter when the entry carries one (movements). */
  counter_no?: number | null;
  /** Actor's permanent till identity (245: Owner 99, Owner 2 98,
   *  Counter 1 user 1...). When present it IS the drawer — an
   *  owner expense / supplier payment charges the Owner till,
   *  never unattributed, never another counter. The fetchers
   *  read COALESCE(row stamp, actor's current till): the stamp
   *  written on the row at entry time, else the actor's till
   *  today. `till_counter_stamped` says which one this is. */
  till_counter_no?: number | null;
  /** True when till_counter_no is the stamp stored on the entry
   *  row itself (history — it stays in that drawer forever,
   *  whatever role the actor holds today). False/absent = the
   *  unstamped fallback: the actor's CURRENT till, which the
   *  role-range guard below still checks. */
  till_counter_stamped?: boolean;
  /** Branch the entry belongs to. A counter number is only
   *  unique within its branch — Branch 1 Counter 1 and Branch 2
   *  Counter 1 are different drawers (mix audit Dec 17). */
  branch_id?: string | null;
  /** Shift/business date YYYY-MM-DD the entry belongs to. */
  business_date: string;
  created_at?: string | null;
}

export interface DrawerSession {
  counter_no: number;
  opened_by: string | null;
  business_date: string;
  opened_at?: string | null;
  branch_id?: string | null;
}

export interface DrawerActorSaleCounter {
  cashier_user_id: string;
  counter_no: number;
  business_date: string;
  branch_id?: string | null;
}

export interface DrawerAttributionBucket {
  expenses_paisa: number;
  supplier_payments_paisa: number;
  customer_receipts_paisa: number;
  manual_return_refunds_paisa: number;
  /** receipts − expenses − supplier − manual refunds: this
   *  bucket's net effect on drawer cash from attributed entries. */
  net_paisa: number;
}

/** Branch-qualified drawer key: `${branch_id}::${counter_no}`. */
export function drawerCounterKey(
  branchId: string | null | undefined,
  counterNo: number,
): string {
  return `${branchId ?? ""}::${counterNo}`;
}

export interface DrawerAttribution {
  /** Per counter_no, only counters with attributed entries.
   *  Branch-scoped views only — an all-branches view must use
   *  countersByBranch or same-number counters merge. */
  counters: Map<number, DrawerAttributionBucket>;
  /** Per (branch, counter) — the all-branches-safe buckets. */
  countersByBranch: Map<string, DrawerAttributionBucket>;
  /** Owner / unattributed — charged to no counter. */
  unattributed: DrawerAttributionBucket;
  /** Every entry exactly once: Σ counters + unattributed. */
  branch: DrawerAttributionBucket;
}

function emptyBucket(): DrawerAttributionBucket {
  return {
    expenses_paisa: 0,
    supplier_payments_paisa: 0,
    customer_receipts_paisa: 0,
    manual_return_refunds_paisa: 0,
    net_paisa: 0,
  };
}

function addEntry(bucket: DrawerAttributionBucket, entry: DrawerMoneyEntry): void {
  const amount = Math.abs(entry.amount_paisa);
  switch (entry.kind) {
    case "expense":
      bucket.expenses_paisa += amount;
      bucket.net_paisa -= amount;
      break;
    case "supplier_payment":
      bucket.supplier_payments_paisa += amount;
      bucket.net_paisa -= amount;
      break;
    case "customer_receipt":
      bucket.customer_receipts_paisa += amount;
      bucket.net_paisa += amount;
      break;
    case "manual_return_refund":
      bucket.manual_return_refunds_paisa += amount;
      bucket.net_paisa -= amount;
      break;
  }
}

/**
 * Which counter one entry belongs to, or null = owner/unattributed.
 * Recorded counter wins; then the actor's opened session that day
 * (latest opened at/before the entry when they opened several);
 * then the actor's single sale counter that day. Anything else is
 * unattributed — never guessed onto a counter.
 */
export function attributeDrawerEntry(
  entry: DrawerMoneyEntry,
  sessions: readonly DrawerSession[],
  actorSaleCounters: readonly DrawerActorSaleCounter[],
): number | null {
  if (entry.counter_no !== null && entry.counter_no !== undefined) {
    return entry.counter_no;
  }
  if (entry.till_counter_no !== null && entry.till_counter_no !== undefined) {
    const till = entry.till_counter_no;
    // (Audit fix B, Dec 18) A STAMPED entry always stays in its
    // stamped drawer: the stamp was the actor's till when the
    // money moved, so a later role change (Counter 1 promoted
    // to supervisor/owner) must never move that history out of
    // Counter 1's drawer. The role-range guard applies ONLY to
    // the unstamped fallback, where till_counter_no is the
    // actor's CURRENT till identity.
    if (entry.till_counter_stamped) return till;
    // A stale till identity outside the creator's role range must
    // never charge another drawer (owner Dec 17: rent expense on
    // the counter screen). Owner tills are 90-99, supervisor
    // 80-89, counter seats 1-79; out-of-range = unattributed.
    const role = (entry.created_by_role ?? "").toLowerCase();
    if (role === "owner" && till < 90) return null;
    if (role === "supervisor" && (till < 80 || till > 89)) return null;
    if ((role === "counter" || role === "cashier") && till >= 80) return null;
    return till;
  }
  if (!entry.created_by) return null;
  if ((entry.created_by_role ?? "").toLowerCase() === "owner") return null;
  // Branch-qualified signals (mix3 B): a session/sale at another
  // branch must never charge this branch's same-numbered counter
  // in the all-branches view. Unknown branch on either side keeps
  // the legacy match.
  const sameBranch = (branchId: string | null | undefined) =>
    !entry.branch_id || !branchId || branchId === entry.branch_id;
  const ownSessions = sessions.filter(
    (s) =>
      s.opened_by === entry.created_by &&
      s.business_date === entry.business_date &&
      sameBranch(s.branch_id),
  );
  if (ownSessions.length > 0) {
    const counters = [...new Set(ownSessions.map((s) => s.counter_no))];
    if (counters.length === 1) return counters[0];
    // Several counters opened by the same actor: the session that
    // was live when the entry was made (latest opened_at at or
    // before it); no timestamps = ambiguous = unattributed.
    if (entry.created_at) {
      const at = Date.parse(entry.created_at);
      const live = ownSessions
        .filter((s) => s.opened_at && Date.parse(s.opened_at) <= at)
        .sort((a, b) => Date.parse(b.opened_at as string) - Date.parse(a.opened_at as string));
      if (live.length > 0) return live[0].counter_no;
    }
    return null;
  }
  const saleCounters = [
    ...new Set(
      actorSaleCounters
        .filter(
          (s) =>
            s.cashier_user_id === entry.created_by &&
            s.business_date === entry.business_date &&
            sameBranch(s.branch_id),
        )
        .map((s) => s.counter_no),
    ),
  ];
  if (saleCounters.length === 1) return saleCounters[0];
  return null;
}

/** Partition entries into per-counter buckets + unattributed.
 *  Branch is the plain sum, so the tie holds by construction. */
export function summarizeDrawerAttribution(
  entries: readonly DrawerMoneyEntry[],
  sessions: readonly DrawerSession[],
  actorSaleCounters: readonly DrawerActorSaleCounter[],
): DrawerAttribution {
  const counters = new Map<number, DrawerAttributionBucket>();
  const countersByBranch = new Map<string, DrawerAttributionBucket>();
  const unattributed = emptyBucket();
  const branch = emptyBucket();
  for (const entry of entries) {
    const counterNo = attributeDrawerEntry(entry, sessions, actorSaleCounters);
    let bucket: DrawerAttributionBucket;
    if (counterNo === null) {
      bucket = unattributed;
    } else {
      let existing = counters.get(counterNo);
      if (!existing) {
        existing = emptyBucket();
        counters.set(counterNo, existing);
      }
      bucket = existing;
      const key = drawerCounterKey(entry.branch_id, counterNo);
      let byBranch = countersByBranch.get(key);
      if (!byBranch) {
        byBranch = emptyBucket();
        countersByBranch.set(key, byBranch);
      }
      addEntry(byBranch, entry);
    }
    addEntry(bucket, entry);
    addEntry(branch, entry);
  }
  return { counters, countersByBranch, unattributed, branch };
}

/** The counters one actor was working on a date (opened session
 *  first, else their sale counters) — the My Today counter set. */
export function actorCountersForDate(
  userId: string,
  businessDate: string,
  sessions: readonly DrawerSession[],
  actorSaleCounters: readonly DrawerActorSaleCounter[],
  branchId?: string | null,
): number[] {
  const sameBranch = (b: string | null | undefined) =>
    !branchId || !b || b === branchId;
  const fromSessions = [
    ...new Set(
      sessions
        .filter(
          (s) =>
            s.opened_by === userId &&
            s.business_date === businessDate &&
            sameBranch(s.branch_id),
        )
        .map((s) => s.counter_no),
    ),
  ];
  if (fromSessions.length > 0) return fromSessions.sort((a, b) => a - b);
  return [
    ...new Set(
      actorSaleCounters
        .filter(
          (s) =>
            s.cashier_user_id === userId &&
            s.business_date === businessDate &&
            sameBranch(s.branch_id),
        )
        .map((s) => s.counter_no),
    ),
  ].sort((a, b) => a - b);
}
