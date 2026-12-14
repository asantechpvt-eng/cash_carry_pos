# Offline POS sync design (Phase 1 contract)

The counter PC is offline-first: the app and its PostgreSQL
database live on the till PC disk and selling never waits for the
internet. When internet is available, the local database syncs
with the server so the owner sees every branch. Branch data never
mixes.

## What syncs

Push (counter PC -> server), queued in `offline_outbox`
(`offline/sql/001_offline_outbox.sql`) in the same local
transaction as the change itself:

| Entity | Notes |
| --- | --- |
| `sale` | Whole bill incl. items, payments, discount. `entity_id` = the sale `client_ref` UUID. |
| `stock_movement` | Every stock change as a movement (sale deduction, GRN, adjustment, return) — never an absolute stock overwrite. |
| `product` / `price` | Product definition and price changes made on this PC. |
| `customer` / `supplier` | New or edited parties and their ledger entries. |
| `branch_transfer` | Transfer out of this branch; the receiving branch pulls it in. |
| `session` / `day_close` | Shift open/close and day close figures. |

Pull (server -> counter PC): products/prices changed at head
office, customers/suppliers, branch transfers sent to this
branch, settings (printer names, discount schemes), and the
owner's branch list. `offline_sync_state.last_pull_at` is the
high-water mark; pull is by `updated_at` + id cursor.

## Branch scoping

- Every outbox row carries `branch_id`; every synced table row
  carries its branch (stock through its location's branch).
- Staff are bound to their own branch (server-side, as today);
  only the owner can switch branches and see all branches.
- The sync receiver rejects a pushed row whose `branch_id` is not
  the sending device's branch (owner devices excepted). A counter
  can never write into another branch.

## Conflict and idempotency rules

- **No duplicate bills, ever.** Each bill gets a client-generated
  UUID (`client_ref`) before it is saved. The server already
  dedupes on it: pushing the same sale again returns the original
  bill with `duplicate: true` and changes nothing (proven locally
  in Phase 1). The outbox is unique on `(entity, entity_id,
  action)`, so re-queueing the same change updates one row.
- **Order is preserved.** Push sends pending rows oldest first and
  stops at the first failure; unsent rows stay queued with an
  attempt count and last error.
- **Stock is movements, not totals.** Two counters selling the
  same product offline both push their deductions; the server
  applies both. Nobody overwrites anybody's stock figure.
- **Master data (product/price/customer/supplier): last writer
  wins** by `updated_at`, with the losing version kept in the
  audit log. Price changes made offline apply to bills rung after
  the change on that PC; bills already rung keep their stored
  prices forever.
- **Money rows are append-only.** Sales, payments, ledger entries
  and day closes are never edited by sync; corrections are new
  rows (void/return) that sync the same way.
- **Branch transfer** is two movements (out of branch A, into
  branch B) linked by one transfer UUID; B's stock rises only
  when B pulls and confirms receipt.

## Phase 1 status

Built and proven locally: the outbox table, queue + push client
(`offline/sync.mjs`), mock-receiver push with dedupe, and the
server-side `client_ref` duplicate guard against the local app.
Not yet built: the server sync receiver endpoint, the pull side,
device registration/token, and automatic background sync. Phase 1
does not connect to the live server.

## Two-way sync + auto sync (owner Dec 15, 2026)

"Local data update kryn to live pr jay or agr live sy data update
kryn to local pr b ay — like mn stock kahi sy b update kru."
True two-way for stock/GRN/sales, products/prices/discounts,
customers/suppliers/ledgers, expenses/receiving/Head Office and
settings. Rules in `offline/sync-merge.mjs` (unit-proven):
master records last-write-wins per record with the loser kept in
`sync_conflicts` (visible log); stock only as delta movements
applied once by UUID (local +5 and live -2 merge to +3, re-sync
never double counts); money rows append-only deduped by client
UUID; deletes as tombstones both ways. Server tables:
migration 239. Auto sync settings (ON/OFF, 1/5/10/15/30/60 min,
last sync, next countdown, pending count, Sync Now) live in the
desktop app menu + `%APPDATA%\CashCarryOfflinePOS\sync-settings.json`;
net wapas aane par immediate sync try hota hai.
