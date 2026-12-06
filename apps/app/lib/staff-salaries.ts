// Staff Salaries summary for the Accounting Dashboard — the pure
// aggregation half (the payroll-math.ts pattern: this module is
// dependency-free so node --test can pin it; lib/owner-dashboard.ts
// does the DB reads and hands rows in).
//
// Canonical sources only — nothing here computes pay:
//   monthly_salary_paisa      employee_profiles, via listEmployees()
//                             (the same rows Payroll & HR edits).
//   advances_outstanding      lib/payroll.ts outstandingAdvancePaisa()
//                             — the FIFO open-advance balance the
//                             salary sheets themselves settle against.
//   rider_fees_earned_paisa   rider_settlements.fees_earned_paisa
//                             summed over the dashboard period (the
//                             immutable per-rider/day settlement
//                             snapshots a supervisor signs off — the
//                             same rows postDay reads into the books).
//                             DISPLAY ONLY: it is never added to the
//                             salary bill or any total that also
//                             carries a journal figure (the P&L's
//                             rider-fees line is the journal split of
//                             the same settlements once days post —
//                             counting both would double-count).
//   bonus_paisa               payroll_adjustments kind='bonus' for
//                             ONE salary month (bonus_period — the
//                             month containing the dashboard period's
//                             end; bonuses are month records, they
//                             have no day to split by). These are
//                             the exact rows the month's salary
//                             sheet adds as its Bonus line — inside
//                             the sheet's single Dr 5300 posting,
//                             never a second entry.
//   self_order_dues_paisa     lib/staff-self-orders.ts
//                             outstandingSelfOrderPaisa() — confirmed
//                             staff self orders not yet settled by a
//                             finalized salary sheet (the sheet
//                             deducts them FIFO after advances,
//                             within the remaining net). Same "owed
//                             back right now" posture as advances.
//   owner_khata_outstanding   lib/owner-khata.ts
//                             ownerKhataOutstanding() — the SUM of
//                             the owner khata's entries, the exact
//                             figure My Khata shows. It is what the
//                             OWNER personally owes the till, so it
//                             rides the section as its own line and
//                             is NEVER folded into the staff dues
//                             totals.
// The section answers two owner questions: "what does staff cost me
// per month?" (Σ monthly salaries of ACTIVE staff) and "what do
// staff currently owe back?" (Σ open advances + Σ self-order dues),
// plus one line for the owner's own khata. A member who has
// left (employment_status 'left') or whose login is deactivated is
// excluded from BOTH totals and from the list — their history lives
// on the salary sheets, not in the running cost picture.

export interface StaffSalaryEmployeeRow {
  user_id: string;
  full_name: string;
  staff_code: string | null;
  role_name: string | null;
  monthly_salary_paisa: number;
  advances_outstanding_paisa: number;
  /** Delivery fees earned in the dashboard period (riders only —
   *  rider_settlements snapshots). 0 for everyone else; a fees-only
   *  rider legitimately has monthly_salary_paisa 0/null. */
  rider_fees_earned_paisa: number;
  /** Bonuses recorded for bonus_period's salary month
   *  (payroll_adjustments kind='bonus') — riders included. */
  bonus_paisa: number;
  /** Confirmed staff self orders still owed right now
   *  (outstandingSelfOrderPaisa — the FIFO balance the next
   *  finalized salary sheet settles after advances). */
  self_order_dues_paisa: number;
}

export interface StaffSalariesSummary {
  employees: StaffSalaryEmployeeRow[];
  /** Σ monthly salaries of the listed (active) staff. */
  total_monthly_salary_paisa: number;
  /** Σ open advances of the listed staff. */
  advances_outstanding_paisa: number;
  /** Σ rider fees of the listed staff for the period — shown as its
   *  own line, NEVER folded into the salary bill (see header). */
  total_rider_fees_paisa: number;
  /** The salary month ('YYYY-MM') the bonus figures belong to. */
  bonus_period: string;
  /** Σ bonuses of the listed staff for bonus_period. */
  total_bonus_paisa: number;
  /** Σ self-order dues of the listed staff (owed back right now). */
  total_self_order_dues_paisa: number;
  /** The owner's personal khata outstanding (ownerKhataOutstanding)
   *  — a single tenant-level figure shown as its own line; NOT a
   *  staff due and never part of the staff totals above. */
  owner_khata_outstanding_paisa: number;
}

/** pg returns int8 as string; profile columns can also be null. */
const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

export function summarizeStaffSalaries(
  employees: readonly Record<string, unknown>[],
  outstandingByUser: ReadonlyMap<string, number>,
  riderFeesByUser: ReadonlyMap<string, number> = new Map(),
  bonusesByUser: ReadonlyMap<string, number> = new Map(),
  bonusPeriod = "",
  selfOrderDuesByUser: ReadonlyMap<string, number> = new Map(),
  ownerKhataOutstandingPaisa = 0,
): StaffSalariesSummary {
  const rows: StaffSalaryEmployeeRow[] = [];
  for (const e of employees) {
    if (e.user_active === false) continue;
    if ((e.employment_status ?? "active") !== "active") continue;
    const userId = String(e.user_id ?? "");
    if (!userId) continue;
    rows.push({
      user_id: userId,
      full_name: String(e.full_name ?? ""),
      staff_code: (e.staff_code as string | null) ?? null,
      role_name: (e.role_name as string | null) ?? null,
      monthly_salary_paisa: num(e.monthly_salary_paisa),
      advances_outstanding_paisa: num(outstandingByUser.get(userId) ?? 0),
      rider_fees_earned_paisa: num(riderFeesByUser.get(userId) ?? 0),
      bonus_paisa: num(bonusesByUser.get(userId) ?? 0),
      self_order_dues_paisa: num(selfOrderDuesByUser.get(userId) ?? 0),
    });
  }
  return {
    employees: rows,
    total_monthly_salary_paisa: rows.reduce(
      (a, r) => a + r.monthly_salary_paisa,
      0,
    ),
    advances_outstanding_paisa: rows.reduce(
      (a, r) => a + r.advances_outstanding_paisa,
      0,
    ),
    total_rider_fees_paisa: rows.reduce(
      (a, r) => a + r.rider_fees_earned_paisa,
      0,
    ),
    bonus_period: bonusPeriod,
    total_bonus_paisa: rows.reduce((a, r) => a + r.bonus_paisa, 0),
    total_self_order_dues_paisa: rows.reduce(
      (a, r) => a + r.self_order_dues_paisa,
      0,
    ),
    owner_khata_outstanding_paisa: num(ownerKhataOutstandingPaisa),
  };
}
