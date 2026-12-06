# Retail Stock Locations + Transfers — Design Note (C3, migration 041)

AsanTech Retail POS · Stock locations step · Branch `retail-c3-transfers`

## Model

Migration 041 adds three tables and one column; nothing existing is
recreated or backfilled.

- `stock_locations`: a named place stock can sit — `name` (unique per
  tenant), `kind` (`store` / `godown`), an optional `branch_id`
  (a store may belong to a branch; a godown usually does not), and
  `is_active`.
- `stock_batches.location_id` (new, nullable FK to
  `stock_locations`): which location a batch sits in. **NULL means
  the tenant's main store.** Every batch created before 041 keeps
  NULL and stays valid — no backfill is needed or performed.
- `stock_transfers`: the movement header — per-tenant `transfer_no`
  (`TRF-1`, `TRF-2`, …, assigned at draft creation by locking the
  tenant row, the GRN-038 pattern), nullable `from_location_id` /
  `to_location_id` (NULL on either side = the main store), `status`,
  `created_by`, and `dispatched_by` / `dispatched_at` /
  `received_by` / `received_at` stamps.
- `stock_transfer_items`: the requested lines — product, `qty` in
  base units, an optional chosen `batch_id`, and `batch_no` /
  `expiry_date` snapshots of that batch taken at creation (NULL when
  no batch was chosen — FEFO decides at dispatch).
- `stock_transfer_batches`: the dispatch record, the counterpart of
  `retail_sale_batches` (037) — per transfer item, which source
  batch each slice came out of, with `qty`, `batch_no`, `expiry_date`
  and `cost_paisa` snapshots. FEFO can split one line across several
  batches, so this child table — not the item's single `batch_id` —
  is the source of truth for receive and for cancel-returns.

All tables carry `tenant_id` + RLS with the hardened policy shape
from 002, like 036–039. Quantities are `numeric(14,3)`; cost
snapshots are integer paisa.

## Location semantics — the phase scope, stated exactly

- A batch's location is its `location_id`; **NULL = the main store**.
- Locations are a **tracking and transfer layer** in this phase.
  Counter sales (037 FEFO) and GRN receive (038) **do not filter by
  location**:
  - Sales sell from the **pooled stock** across all locations — the
    counter neither knows nor cares which location a batch sits in,
    and its availability check sums every batch of the product.
  - A GRN receive lands in the main store (its batches carry NULL
    `location_id`), exactly as before 041.
- A transfer is how stock is **formally moved and accounted**
  between locations. Receiving a transfer recreates the batches **at
  the destination location** (`location_id` = destination, or NULL
  when the destination is the main store). Because sales ignore
  location for quantities, stock received into a store location is
  immediately sellable from the pool — the transfer's purpose is the
  accountable movement and the per-location quantities on the
  Transfers screen, not a sales gate.
- A later phase may scope counter selling to a location; that would
  be a change to 037's FEFO query and is deliberately **not** made
  here.

## Transfer state machine

```
draft      --dispatch--> in_transit
in_transit --receive-->  received
draft      --cancel-->   cancelled
in_transit --cancel-->   cancelled   (stock returns to the source)
```

`received` and `cancelled` are terminal. The machine is enforced in
app code (`canTransferAction` / `nextTransferStatus` in
`lib/retail-transfer.ts`), not by triggers — the same choice as GRN
receiving in 038, so the rules stay readable and unit-tested. Any
action attempted from a wrong status is a **409** and changes
nothing.

### Create (draft)

`POST /api/retail/transfers` validates that both locations exist
and differ (two main-store references count as the same place),
that every product exists, and that a chosen batch belongs to the
line's product **and** sits at the source location (NULL location
matches the main store). Creating a draft moves **no stock**.

### Dispatch (draft → in transit)

One transaction, two phases — plan, then apply:

1. **Plan**: for each line, the source location's batches are locked
   `FOR UPDATE` in FEFO order (`expiry_date NULLS LAST, received_at`
   — the 036 index order) and the deduction is planned against an
   in-memory copy of the pool, so repeated lines of one product draw
   from one shrinking pool. A line with a chosen batch may draw
   **only** from that batch. No writes happen in this phase.
2. **Apply**: only when every line planned — deductions are applied
   to `stock_batches`, each slice is recorded in
   `stock_transfer_batches`, and the status flips to `in_transit`
   with the dispatch stamps.

The two phases matter because `withTenant` commits when its
callback returns normally: planning first means an insufficient-
stock outcome has written nothing. **Insufficient stock at the
source is a 409** naming the product, the available and the
requested quantities.

### Receive (in transit → received)

One transaction: the dispatch allocations are collapsed per
destination batch key and recreated at the destination using the
**GRN merge rule** (038, `planBatchMerges`) extended with location:
same product + `batch_no` + `expiry_date` + destination location
merges into the existing batch (quantities sum, latest cost wins);
otherwise a new batch is inserted at the destination location with
the allocation's batch identity and cost. Then the status flips to
`received` with the receive stamps.

### Cancel (draft / in transit → cancelled)

From `draft`, only the status flips — nothing has moved. From
`in_transit`, every allocation in `stock_transfer_batches` is
returned to its **exact source batch row** in the same transaction
(the rows still exist — the allocations table holds them under a
RESTRICT foreign key), then the status flips to `cancelled`.

## API

All routes are gated `requireFeature("retail_catalog")` (the
business-type gate in 035 runs first — a restaurant tenant always
gets 403). Reads allow owner / supervisor / cashier; every write is
owner / supervisor. All mutations are audit-logged.

- `GET /api/retail/locations` — locations with per-location tracked
  totals (quantity + batch count), plus the main-store pool summary.
- `POST /api/retail/locations` — `{ name, kind, branchId? }`.
- `GET /api/retail/transfers` — recent transfers (max 100) with item
  counts and total quantities; location names resolved, NULL shown
  as "Main Store".
- `GET /api/retail/transfers/[id]` — one transfer with items and
  their dispatch allocations.
- `POST /api/retail/transfers` — create a draft (see above).
- `POST /api/retail/transfers/[id]/dispatch` — see above.
- `POST /api/retail/transfers/[id]/receive` — see above.
- `POST /api/retail/transfers/[id]/cancel` — see above.

The stock API (`GET /api/retail/stock`) now also returns each
batch's `location_id` (additive) so the transfer wizard can offer
the batches that actually sit at the chosen source.

## UI (`/retail/transfers`)

- **Location cards**: the Main Store pool plus one card per location
  — name, type (Store / Godown), branch when linked, and the total
  quantity tracked there.
- **Add a Location**: name, type, optional branch.
- **Transfers table**: number, From → To, item count, total
  quantity, status pill (Draft / In Transit / Received / Cancelled),
  and the action valid for the status — Dispatch, Receive, Cancel.
- **New Transfer dialog**: From / To selects (Main Store included),
  product lines with quantity and an optional batch select listing
  the product's batches at the source location from
  `GET /api/retail/stock` ("First Expiry First Out" is the default).
  Creating the transfer saves a draft; dispatching is a separate,
  explicit step.
- Sidebar: "Transfers" renders retail-only (`NAV_RETAIL_ONLY`),
  behind the `retail_catalog` feature (`NAV_FEATURES`) and the
  owner / supervisor roles (`NAV_ROLES`) — fail-closed on all three,
  mirroring the server gates.

## Restaurant transfers — why this does not mirror them

The restaurant suite has branch transfers for ingredients (017,
`branch_transfers` in `lib/inventory-extras.ts`), but they execute
**immediately at creation** as paired ledger movements
(`transfer_out` / `transfer_in`) against a per-branch stock ledger —
there is no draft / in-transit state to mirror, and retail stock is
batch-based, not ledger-based. The retail flow therefore uses the
state machine specified for this phase; its dispatch/receive split
matches how goods physically move between a godown and a store.

## Scope boundaries / later phases

- Sales and GRN receiving ignore location (see semantics above) —
  per-location selling scopes are a later phase.
- No partial receive: a transfer is received whole or not at all.
- Locations cannot be edited or deactivated from the UI in this
  phase (`is_active` exists in the schema; the API honours it by
  refusing inactive locations as transfer endpoints).
