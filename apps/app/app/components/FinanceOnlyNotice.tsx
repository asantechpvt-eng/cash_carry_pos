// Finance privacy lockdown (owner order, Oct 22 2026): the money
// book — Expenses, Accounting, the Accounting Dashboard (P&L) and
// Payroll & HR — belongs to the owner and the accountant ONLY.
// The page shells of those areas render this notice server-side for
// every other role (the APIs refuse them too, and the nav entries
// never render): the refusal is the page, with no figures anywhere
// in it. Server component — no client JS, nothing to leak.
export default function FinanceOnlyNotice({
  area,
  place = "restaurant",
}: {
  area: string;
  /** What to call the tenant's business — retail-family pages pass
   *  "shop" (owner Dec 5, 2026: no restaurant mention in the Cash
   *  & Carry POS); restaurant tenants keep the default. */
  place?: "restaurant" | "shop";
}) {
  return (
    <main className="mx-auto w-full max-w-xl px-4 py-16">
      <div className="rounded-2xl border border-line bg-panel p-8 text-center shadow-xl">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-emerald-400">
          Owner &amp; accountant only
        </p>
        <h1 className="mt-2 text-xl font-bold tracking-tight text-ink">
          {area} is part of the money book
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-muted">
          Expenses, accounting, profit &amp; loss and staff salaries are
          visible only to the {place}&rsquo;s owner and its
          accountant. Your role doesn&rsquo;t include them, so there is
          nothing to show here.
        </p>
      </div>
    </main>
  );
}
