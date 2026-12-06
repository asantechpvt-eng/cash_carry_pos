# Retail Counter — Design Note (C1, migration 037)

AsanTech Retail POS · Counter step · Branch `retail-c1-counter`

## Order-model decision

Retail sales go in **new tables** — `retail_sales`, `retail_sale_items`
and `retail_sale_batches` (migration 037) — and **not** in the restaurant
`orders` tables. Restaurant orders are tied to tables, KDS tickets,
order types, waiter/rider flows and till sessions; a shop counter has
none of those, and reusing `orders` would drag all of that machinery
into every retail sale (and retail concepts — counters, packs/cartons,
weight quantities, batch expiry — into the restaurant flow). The two
suites share the tenant, branch, user and customer tables only.

Assumes migration 036 (`products`, `product_units`, `stock_batches`)
exists; 037 does not recreate it.

## Model

- `retail_sales`: tenant, branch, `counter_no`, cashier user, optional
  customer, `status` (`completed` / `void`), `payment_method`
  (`cash` / `card` / `split`, recorded simply), `rate_type`
  (`retail` default / `wholesale`), and integer-paisa
  `subtotal_paisa`, `discount_paisa`, `total_paisa`, `given_paisa`,
  `change_paisa`. A CHECK keeps `total = subtotal - discount`.
- `retail_sale_items`: product, optional unit, name/unit snapshots,
  `qty` (numeric — fractional for weight), `factor_to_base`,
  `base_qty`, server-resolved `unit_price_paisa`, `line_total_paisa`.
- `retail_sale_batches`: the FEFO record — per sale item, which batch
  was deducted and how much (in base units).

All three tables carry `tenant_id` + RLS with the hardened policy
shape from 002, like 036.

## Pricing and totals (server-side, always)

The client never supplies a trusted price or total. At completion the
server, in one transaction (`lib/retail-sale-store.ts`):

1. Resolves each line's price from the catalog: the unit's price
   override for the selected rate when set, otherwise the product's
   price for that rate (`lib/retail-sale.ts` `resolveUnitPricePaisa`).
   An override is the price of one of that unit — it is not multiplied
   by `factor_to_base`.
2. Computes line totals (`round(unit_price × qty)` paisa), subtotal,
   total (`subtotal - discount`) and change (`given - total`, cash).
   Card sales with no given amount are recorded as given = total.
   Cash/split sales with `given < total` are rejected.
3. Deducts stock FEFO and writes the sale, lines and batch records.

The counter UI previews totals with the same pure functions, so the
preview and the stored figures follow one rule set.

## FEFO stock deduction

Requirements are aggregated per product in **base units**
(`qty × factor_to_base` — a carton of 12 consumes 12 pieces). Batches
are read `FOR UPDATE` ordered by `expiry_date NULLS LAST, received_at`
(the `idx_stock_batches_fefo` order from 036) and allocated by the
pure `allocateFefo` function (integer milli-unit arithmetic, so
fractional quantities cannot drift). If the batches together cannot
cover a product, the whole sale is rejected with a clear English error
naming the product, the available and the requested quantities — no
partial sale, and stock never goes negative (the 036
`qty_on_hand >= 0` CHECK is the backstop).

## API

All routes are gated `requireFeature("retail_counter")` (the
business-type gate in 035 runs first — a restaurant tenant always gets
403) and role-gated to owner / supervisor / cashier.

- `POST /api/retail/sales` — body
  `{ items: [{ productId, unitId?, qty }], payment: { method, givenPaisa },
    customerId?, branchId?, counterNo?, discountPaisa?, rateType? }`.
  `rateType` defaults to `"retail"`; wholesale rate selection in the UI
  is a later phase. Returns `201 { sale }` with items and their FEFO
  batch records. `branchId` defaults to the cashier's branch, then the
  first active branch.
- `GET /api/retail/sales?date=YYYY-MM-DD&counterNo=N&limit=50` — recent
  sales with items, newest first.
- `GET /api/retail/counter` — the counter screen's load: active
  products with units and summed batch stock, plus branches. Gated on
  `retail_counter` (not `retail_catalog`) so the selling surface works
  without the catalog admin module.

## Counter UI (`/retail/counter`)

- Search-first top bar ("Scan barcode or search by name", autofocus).
  Typing a barcode and pressing Enter adds the product (base unit) or
  the unit whose barcode matches, at quantity 1; otherwise the text
  filters the grid by name / SKU / barcode / brand.
- Style C product cards (shared `ItemCard` photo/text/accent pieces):
  big price, stock badge (Available / Low / Out of Stock, from the
  summed batch quantity), pack pills for sellable units. Out-of-stock
  products are disabled. Clicking a card opens a dialog to choose the
  unit (base / pack / carton, each with its price) and quantity, then
  Add — the till dialog pattern.
- Bill rail: line steppers (0.25 steps for kg/g base units; the
  quantity input accepts decimals), Subtotal, Discount, Total, Amount
  Given and Change always visible, Cash/Card payment, and the final
  button "Complete Bill — Change Rs. X", disabled until items exist
  and (for cash) given ≥ total.
- "Add to Credit" is present but **disabled**, labelled as available in
  the Credit Ledger phase. No credit logic is faked in this phase.
- Held bills are **client-side only** (localStorage on this device,
  labelled on screen as held on this device): hold, resume, discard.
  There are no server holds in this phase.

## Navigation

The sidebar gains "Retail Counter" (`/retail/counter`), visible only
when `/api/me` resolves the tenant as `businessType: "retail"` **and**
the `retail_counter` feature is on **and** the role is
owner/supervisor/cashier (fail-closed on all three, mirroring the
server gates). Restaurant tenants see no change.

## Scope boundaries / later phases

- No credit (udhaar) sales, no wholesale rate selection in the UI, no
  server-side held bills, no sale void/refund UI (the `void` status
  exists in the schema for that phase), no receipt printing yet.
- Migration 037 is code only until it is run against a database in the
  normal deploy flow.
