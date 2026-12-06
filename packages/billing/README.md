# @asantech/billing — the single billing engine

**One rule above all: every total in AsanTech POS is computed here and nowhere else.**
The till, the printed receipt, the order history, reports, refunds — all of them show
the number this package produced. Totals can therefore never disagree with each other
(the exact failure found in both competitor systems studied).

## Rules

1. **Integer paisa only.** All inputs and outputs are integer paisa
   (Rs 1 = 100 paisa). No floats anywhere; rounding happens once, at a defined
   step, with a defined rule.
2. **One calculation order, always the same:**
   line items → line discounts → order discount → taxable base → tax (rate depends
   on the tenant's configured tax model, e.g. per payment method) → service/other
   charges → grand total. Every consumer gets the full breakdown, not just a total.
3. **Charge names come from configuration, once.** The name a charge has here is
   the name shown on the till, the payment screen and the receipt — identical
   everywhere.
4. **Discounts never fail silently.** If a discount cannot apply, the engine returns
   the reason (minimum order not met, expired, supervisor approval required, …).
   Conditions are known *before* approval, never revealed after.
5. **Tax is computed, not configured per screen.** GST/service-charge rates live in
   tenant settings; the engine applies them — screens never hold their own rates.
6. **Pure and testable.** No database, no network, no clock-dependence inside the
   engine — same input always gives the same output, so the whole engine is covered
   by unit tests. **No change to this package merges without its tests passing.**
7. **Acceptance case (Phase 2 gate).** The engine must reproduce the reference test
   sale exactly: Zinger Rs 380 + Mango Lassi Rs 180, 12% staff discount, service
   charge and 18% GST → **Total Rs 602, change from Rs 1,000 = Rs 398.**
