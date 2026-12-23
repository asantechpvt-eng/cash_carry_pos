# Cash & Carry Offline POS

One app on the counter PC. The POS, its database and the bill
printer service all start together — there is no separate printer
app to install or run. Selling works with no internet.

## Linux app (Ubuntu / Debian, 64-bit)

Download one file from
https://cashcarry.asanaipos.com/offline-updates/ :

- `CashCarry-Offline-POS-<version>.AppImage` — recommended.
  Right-click -> Properties -> Permissions -> Allow executing, or
  `chmod +x CashCarry-Offline-POS-*.AppImage`, then double-click.
  Updates itself silently like the Windows app, and counters can
  take the update from the main computer over the shop network.
  Needs Ubuntu 24.04 / Debian 12 or newer. If double-click does
  nothing, install FUSE once: `sudo apt install libfuse2t64`
  (Ubuntu 24.04) or `sudo apt install libfuse2` (older Ubuntu).
- `CashCarry-Offline-POS-<version>.deb` — install with
  `sudo apt install ./CashCarry-Offline-POS-*.deb`, then open
  "Cash & Carry Offline POS" from the app menu. A .deb cannot
  update itself silently (admin password needed), so update by
  downloading the new .deb the same way.

Nothing else to install: the database (PostgreSQL 16) and the
printer service are inside the app. First run asks Main computer
or Counter — same as Windows, and Windows/Linux computers mix in
one shop (a Linux counter connects to a Windows main and the
reverse). The app opens itself at sign-in. Shop data stays in
`~/.config/CashCarryOfflinePOS` — update/uninstall never deletes it.

Bill printer: add it once in Ubuntu Settings -> Printers as a raw
queue named `POS-80` (for example
`sudo lpadmin -p POS-80 -E -v usb://... -m raw`), then set the
name in POS Settings -> Printers -> Bill printer.

## Tarball (advanced / Phase 1)

Needs Node.js 20+, system PostgreSQL 16
(`sudo apt install postgresql-16`) and the printer added in
Ubuntu Settings -> Printers. From the package folder:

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

Design and rules: `offline/SYNC.md`. Connect from the header
Sync popup: enter the shop's own sync server address (chosen by
the owner, e.g. `pos.akcc.pk`) and sign in once with the live
owner account — registration writes `sync-config.json`
(`{ "serverUrl": "https://pos.akcc.pk", "deviceToken": "..." }`)
into the app data folder. Then POS menu > Sync / Import Live Data:
the first sync imports all live products, stock, prices,
customers, suppliers, users and settings (resumable), later
syncs are delta only and offline bills push up first.

- v1.1.26: wholesale line mode preserve (F7 retail add par pehle wholesale line par Default Discount nahi).

<!-- build retry Dec 23, 2026: linux runner flake -->
