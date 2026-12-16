# Cash & Carry Offline POS (Phase 1)

One app on the counter PC. The POS, its database and the bill
printer service all start together — there is no separate printer
app to install or run. Selling works with no internet.

## What you need on the Ubuntu counter PC (one time)

1. Node.js 20 or newer.
2. PostgreSQL 16: `sudo apt install postgresql-16`
   (Phase 1 uses the system PostgreSQL; a bundled database inside
   the package is a later step.)
3. The bill printer added in Ubuntu Settings -> Printers
   (for example `POS-80`, Ready).

## Start

From the package folder:

```
sh start-offline-pos.sh
```

First start creates the local database, loads the shop data
structure and the Alkareem Cash and Carry shop, then opens everything:

- POS: http://127.0.0.1:3100
- Printer service (inside this app): http://127.0.0.1:8080
- Login details are written to `login.txt` in the app data folder
  on this PC only.

Press Ctrl+C in that terminal to stop. The POS, the printer
service and the database all stop together. Your bills and stock
stay saved on this PC's disk for the next start.

## Settings

- Bill printer name: POS Settings -> Printers -> Bill printer
  (shop printer is set to `POS-80`).
- Ports and data folder can be changed with environment values
  `OFFLINE_APP_PORT`, `OFFLINE_PRINTER_PORT`, `OFFLINE_PG_PORT`,
  `OFFLINE_DATA_DIR` (see `offline/launcher.mjs`).

## Sync

Design and rules: `offline/SYNC.md`. Put `sync-config.json`
(`{ "serverUrl": "https://cashcarry.asanaipos.com", "deviceToken": "..." }`)
in the app data folder, then POS menu > Sync / Import Live Data:
the first sync imports all live products, stock, prices,
customers, suppliers, users and settings (resumable), later
syncs are delta only and offline bills push up first.

- v1.1.26: wholesale line mode preserve (F7 retail add par pehle wholesale line par Default Discount nahi).
