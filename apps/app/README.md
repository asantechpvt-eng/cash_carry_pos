# @asantech/app

The single Next.js application. Everything the user sees and the entire backend API
live here — one app, one codebase, one deploy (no split stacks).

**Will live here (by phase):**

- App picker / login (password or PIN) — Phase 0
- Merchant dashboard: branches, tables, menu engine, taxes, payment modes — Phase 1
- POS till: offline-first cart, payments, receipts — Phase 2
- KDS screens and live order boards — Phase 3
- Operations (order history, customers) and core reports — Phase 4
- Order taking, storefront, accounting/FBR, payroll, loyalty — later phases

**Standing rules for this app:**

- It never calculates a bill total itself — all totals come from `@asantech/billing`.
- All data access goes through `@asantech/db` (tenant context + RLS on every request).
- The till must work offline: orders queue locally and sync; no sale may ever be lost.

**Phase 0 status:** placeholder only. The Next.js app itself is scaffolded in the
Phase 0 build step (deliberately not installed as part of this skeleton).
