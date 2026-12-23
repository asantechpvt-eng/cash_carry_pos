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
- The sync receiver does NOT bind a device to one branch
  (corrected Dec 24, 2026 — earlier wording claimed a
  device-branch rejection that the code never implemented):
  the device record carries no branch, authorisation is by
  device token + the pinned tenant only, and receivers check
  that a pushed row's `branch_id` EXISTS (tenant isolation is
  enforced by the pinned tenant / RLS). One registered main
  computer serves every branch of its own shop. Whether a
  device should ever be bound to a single branch is an open
  owner decision — it is not implemented today.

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
migration 242. Auto sync settings (ON/OFF, 1/5/10/15/30/60 min,
last sync, next countdown, pending count, Sync Now) live in the
desktop app menu + `%APPDATA%\CashCarryOfflinePOS\sync-settings.json`;
net wapas aane par immediate sync try hota hai.

## Live-data import: first full, then delta (owner Dec 15, 2026)

"Live data sara offline add — products, stock, prices, customers,
suppliers, users, settings. First full, then delta. Duplicate/mix
na ho."

- Server: `GET /api/offline-sync/pull?table=<allowlisted>&since=&until=&cursor=&limit=`
  (lib/offline-sync-tables.ts). Read-only, device-token auth,
  tenant pinned by `OFFLINE_SYNC_TENANT_ID`, no-store responses.
  First response fixes `snapshotAt`; every page/table passes it
  back as `until`, so the full import is one consistent point in
  time (46k+ products paginated at 1000/page, cursor =
  updated_at + primary key, nothing skipped or repeated).
- Client: `offline/live-import.mjs`. First sync imports every
  allowlisted table (branches, roles, users + credential hashes
  so the same logins/PINs work offline, departments, locations,
  suppliers, customer types, customers, products, units,
  barcodes, branch/customer prices, stock batches, banks,
  customer/supplier ledger rows, GRNs + purchase returns so
  payables tie, schemes, expense categories, payment methods,
  tax profiles, label/receipt designs, loyalty, printer and
  tenant settings, role/user permissions). Live UUIDs are
  preserved and every row maps onto the one local tenant and
  upserts by primary key — re-import updates in place, never
  duplicates, never mixes a second shop. A server shop change
  mid-sync stops the import. Progress is saved per table, so an
  interrupted full import resumes the same snapshot.
- Demo seed (Demo Tea/Sugar, owner@offline.local, demo branch/
  roles/store) is archived — renamed + deactivated, never
  deleted — as live rows arrive; demo logins cannot sign in
  beside real data.
- Later syncs are delta only (`updated_at`/`created_at` after
  the last snapshot), except stock batches, which re-snapshot
  every sync (under a thousand rows) and reconcile away batches
  gone from live; locally created GRN batches are kept. Offline
  bills push BEFORE the delta pull; if bills are still pending
  the pull waits, so live stock can never resurrect stock an
  offline bill already sold.
- Security: the export carries password/PIN hashes, so it only
  ever travels over HTTPS to the token-authorised main computer;
  the token lives only in `%APPDATA%\CashCarryOfflinePOS\sync-config.json`,
  only its SHA-256 hash lives on the server, and no live data is
  baked into the installer or the repo. Lockout counters are
  cleared on arrival so a live lockout cannot lock offline.
- Known remainder: hard-deleted master rows (product/customer
  deleted outright on live, not deactivated) do not yet travel
  as tombstones; deactivation does. Non-sale money receivers
  landed in slice C below.

## Header Sync popup + token-free registration (owner Dec 16, 2026)

Sidebar Sync panel removed. The AK red/gold **Sync** button in the
top header opens a premium popup (connection, last sync, pending
bills, Sync Now, Auto ON/OFF + interval). First connection is
token-free for the owner: sign in once in the popup with the live
owner account; `POST /api/offline-sync/register` verifies that
active owner of the pinned Alkareem shop (rate-limited, generic
error) and issues the device credential directly to the main
computer over HTTPS. The owner never sees or pastes a token.
First sync is the full live-data snapshot above; later syncs are
delta only, background, and never slow punching. Cash+ stays
green and Cash- stays red with minus everywhere hisaab is shown.

## Non-sale money sync (mix audit Dec 18, 2026, slice C)

Offline expense, supplier payment/opening/adjustment, customer
receipt/opening/adjustment, till Receiving / Head Office pay /
safe drop / bank deposit, posted GRN, session close, sale void
(of an already-synced bill) and cancel-after-sync deletes now
queue in the same outbox (`offline/money-queue.mjs` scan +
`offline/money-payload.mjs` exact stored payloads) and replay
through `lib/offline-money-sync.ts` receivers behind the device
token. Rules: same offline UUID dedupes (re-push changes
nothing, delta pull upserts by the same id — khata/drawer/
stock never double); amount, date, branch, till stamp, cashier,
method and bank land exact; the journal leg re-posts through
the same helpers the live routes use; offline-created Head
Office accounts, expense heads/categories, suppliers and
customers ride as snapshots and are created or mapped by
identity (account code, category name, customer phone).
Creation gates are not re-run on replay (the money already
moved); a closed live period parks the row with its reason.
Session close lands on the live bucket row with variance hit,
linked deposit and carried float; a conflicting live close
parks with both figures, a re-close of our own synced close
updates exact. GRN stock merges at weighted-average effective
cost like postGrn; a GRN-number clash renumbers on live.
Pull now also carries accounts, expense categories, Head
Office accounts, session closes, expenses and till movements
(same-id upsert, close-linked mirrors dropped), and the khata
ledgers re-snapshot every sync so backdated entries cannot
fall behind a created_at delta.

Known residuals (not faked): purchase returns, stock
adjustments/transfers, manual profit, product/price master
creation and session-open-only rows do not push yet; journal
entries themselves do not pull, so offline journal-based
P&L / Account Transactions misses live-origin journal legs
(the money rows themselves tie on drawer/khata/bank/expense
surfaces); live-side hard deletes (cancelled receiving,
deleted payment) do not travel down as tombstones; a bill
voided before its first sync correctly never exists on live.

## Sync customization, both sides (owner Dec 22, 2026)

The header Sync popup exists on live AND on the offline main
computer with the same settings: ten categories (Products &
Prices, Stock, Customers, Suppliers, Sales & Returns,
Purchases & Returns, Expenses/Payments & Ledgers, Users &
Permissions, Settings & Themes, Held Bills & Sessions), each
with a Live -> Offline and an Offline -> Live switch, plus
Sync ON/OFF, Auto Sync ON/OFF + interval, Sync Now (offline),
last sync and waiting counts per category (offline; live shows
the connected offline main + last sync). Default is everything
ON both ways. Only the owner can change settings; counters
never see sync settings on either side.

Near-realtime (owner Dec 24, 2026): on top of the owner's
interval timer, the desktop shell watches the local outbox —
a pending-count change triggers one auto (delta) run after a
5–10s debounce, and even with nothing pending a light auto
delta run fires about every 30s while Auto Sync is ON, so a
change made on either side reaches the other in seconds. The
watcher honours every gate (main computer only, Sync OFF /
Auto Sync OFF = nothing, retired host refused, no duplicate
run while one is in flight) and only ever runs mode `auto` —
the first import is never automatic and Upload First Time
stays manual-only.

Toggles gate the real paths, never UI-only
(`offline/sync-categories.mjs` is the one definition):
queueing, outbox push (per entity / master table) and table
pull all check them. OFF never loses data — pending rows stay
queued and each category keeps its own pull watermark
(`offline_sync_state.category_pull_at`), so turning a direction
back ON catches up the exact delta. Shop/branches and the sync
settings themselves always travel (control plane), so a
direction turned OFF from live can be turned back ON from
live. Sync OFF is the exception: once it applies offline, turn
it back ON from the offline main.

Settings sync newer-wins: live writes `offline_sync_settings`
(migration 258), offline writes `sync-settings.json` with an
`updatedAt` stamp; the row pulls down and master-captures up,
and `offline/sync-settings-sync.mjs` reconciles before push
and after pull. The overwritten change is conflict-logged.

Gaps filled so every toggle is real both ways: master rows
(products/prices, customers, suppliers, users/permissions,
settings/themes, money masters) are captured offline by local
DB triggers (`offline/master-queue.mjs`, import rows never echo
back) and upserted on live newer-wins with a conflict log
(`lib/offline-master-sync.ts`); live sales/lines/returns and
held bills pull down (offline-origin bills recognised by
`client_ref` and skipped, never duplicated; held bills
full-snapshot reconcile only rows that arrived from live);
purchase returns, stock adjustments/counts/transfers, held
bills and session opens push up exact-once
(`lib/offline-record-sync.ts`). Pull is newer-wins per record
with a visible conflict log in the popup, FK-safe when a
parent category is OFF (row held, watermark held, catch-up on
re-enable), and stock/ledger/held reconcile waits while
offline work is still unpushed. Per-PC device settings
(printer names, login lockout) never sync in either direction.

Known residuals: journal entries themselves still do not pull
(money rows tie on drawer/khata/bank/expense surfaces); a live
hard-delete of a master row travels only when the delete
happens offline (tombstone) — live deactivation travels,
live hard delete does not yet; waiting-work counts are known
only on the offline main computer.

## Sync server address is the owner's own setting (Dec 24, 2026)

"Sync ka link ham ny change krna h... hmary pas subdomain select
krny ka b option ho... ham ny sync k liye subdomain pos.akcc.pk
krni hai... offline mn option add kr do ta k jb ham subdomain
set kr lyn to offline sy easily attach kr skyn... or
cashcarry.asanaipos.com ye wali subdomain offline waly sy hta
do."

- The old hardcoded sync address is gone from the offline app:
  the desktop shell no longer fetches a baked-in register URL,
  and the server register route no longer returns a baked-in
  `serverUrl` — it answers with the public origin the request
  actually arrived on (forwarded host/proto), so the SAME build
  attaches on cashcarry today and on pos.akcc.pk the day that
  subdomain points at the shop's server. No rebuild is needed
  for the move.
- The header Sync popup (offline main computer) has a **Sync
  server address** field. The owner types the subdomain
  (`pos.akcc.pk`), `offline/desktop/sync-server.cjs` normalizes
  and validates it (bare host / https URL / trailing slash / port
  all land on one canonical origin; paths, credentials, plain
  http to a public host and garbage are refused in plain
  English), and registration runs against that address with the
  usual one-time live-owner sign-in. The saved address lives in
  `sync-server.json` on the main computer; the popup shows the
  current sync server and prefills the field from it.
- Safe change rule (no loss, no mix): the address alone changes
  nothing. `sync-config.json` — the address + device token the
  sync worker uses — is rewritten ONLY after a successful owner
  sign-in against the new address; until then the old address
  stays fully active. The stored address is always the owner's
  chosen host (the server's reported origin is accepted only
  when it is that same host). The pending outbox is never
  deleted on a change, and every push/pull rule above (client
  UUID dedupe, movement-only stock, newer-wins masters with
  conflict log, per-category watermarks) is address-independent,
  so work queued under the old address lands exactly once under
  the new one and the first sync after a move is a normal delta
  (Import All / Full Everything stay available in the popup).
- Two-way strength audit (Dec 24, 2026): the two-way machinery
  itself needed no change — push is outbox-based and ordered
  with stop-on-first-failure, pull is snapshot-consistent then
  delta by per-category watermark, stock travels as movements
  only, money is append-only and deduped by client UUID, master
  rows are newer-wins with the loser kept in the conflict log,
  branch scoping is enforced by the receiver, and a shop change
  mid-import stops the import. The only single point of failure
  found was the welded address, fixed above.
- Deliberately NOT touched: the app-update feed URLs
  (`.../offline-updates/`) and the desktop `homepage` still name
  the current update host — that is the update channel, a
  separate system from sync; moving it before the new subdomain
  serves updates would strand installed apps. Move it in the
  same change that points the new subdomain at the server.
- When pos.akcc.pk is set up it must serve the same live app
  (same tenant pin `OFFLINE_SYNC_TENANT_ID`); the register route
  still only accepts the pinned shop's active owner, so an
  address typed wrong can never attach this computer to another
  shop.

## First sync is per-server + Upload First Time (owner Dec 24, 2026)

- **No auto import, ever, on any server.** Registering or
  changing the sync server address imports nothing by itself.
  The first import for a server runs only when the owner clicks
  one of the popup actions (Sync Now / Import All from Live /
  Full Everything / Upload First Time).
- The "first import done" stamp (`full_import_completed_at`)
  now belongs to a server: it is stored together with the
  server origin it was completed against
  (`offline_sync_state.server_url`). When the configured server
  differs from the stamped origin, the first import is pending
  again for the new server (`firstSyncPending`) and that first
  run is forced full for it — a completion earned on the old
  subdomain never counts as the new subdomain's first import.
- **Upload First Time** (popup button, shown only while the
  first sync for the current server is pending): the reverse
  first move for a fresh subdomain — the offline computer's own
  data goes UP first. It queues every local master row
  (products, customers, suppliers, users, settings — full row
  payloads, ids derived exactly as the DB queue triggers derive
  them), re-queues any already-synced outbox rows, refreshes
  queued master payloads, then pushes the whole outbox
  (sales, money, records, masters). Only when the queue drains
  completely is the first-sync stamp written, against the new
  server. A partial drain leaves the stamp unset so the button
  stays available. The mode is manual-only: it exists in the
  desktop IPC whitelist and the popup, never in a live-side
  sync request, so the server can never trigger it.

## Invoice series + session origin (owner Dec 24, 2026)

- **Invoice numbers are per series, never mixed** (migration
  260): `retail_sales.invoice_series` is `live` or `offline`.
  The next-number read and the sale insert both scope
  MAX(invoice_no) to (tenant, branch, counter, series), and the
  unique index is on that same tuple. A live till and the
  offline till on the same counter number run independent
  series. Offline bills keep their printed number when they
  sync up (replay path stays `offline` series); the live-import
  clash check is series-scoped too. The labelling is by local
  ORIGIN, not by print status (corrected Dec 24, 2026 — there
  is no printed flag in the code): every locally punched bill
  is labelled `offline` locally before it pushes, printed or
  not, so it can never land in the live series. The payload's
  `printedInvoiceNo` is likewise simply the bill's local
  invoice number — the number it was punched with on this
  computer — whether or not a slip was actually printed; on
  replay it is kept when free in the offline series, else the
  bill takes the next offline number and keeps the local
  number as its permanent `printed_invoice_no` reference.
- **Till sessions are per origin, both visible** (migration
  261): `retail_cash_counts.origin` is `live` or `offline`.
  Session open/close, the carried float, the drawer cap and
  the closed-bucket guard all read and write only their own
  runtime's origin (`OFFLINE_VERSION` set = offline). Offline
  session open/close arriving by sync is stamped `offline` on
  the server; the local mirror merge keeps origins apart.
  Counter History (dashboard) lists BOTH origins' sessions as
  separate rows tagged **Live** / **Offline**; sales split by
  invoice series exactly, money/movement figures (which carry
  no origin in their source rows) stay on the live row so
  totals never double. Month-close variance and the C7 cash
  position take the latest counted row per origin. On the
  offline computer the same screen shows the live sessions the
  same way — the record is one, the drawers are two.
