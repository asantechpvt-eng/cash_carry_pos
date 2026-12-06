# Desi / Fastfood Restaurant Template — Spec (Oct 25, 2026)

Owner order, Oct 25, 2026 ~05:13 PKT: when a new desi restaurant is
created from the platform admin panel, ALL its features come in
automatically.

## Source of truth

Every value below is verified Oct 25, 2026 from KKR's OWN live DB
`asantech_pos_kkr` (`kkrrestaurant`, the reference desi tenant).
Features + generic settings ONLY — no KKR-specific branding or data
is copied: no receipt header ("Asli Desi Zaika"), no Hasilpur
address, no menu, no brand colour.

## Implementation

- Migration: `infra/db/init/084_desi_template.sql` (schema v84)
  - `tenants.template` — new nullable text column; `'desi_restaurant'`
    for template tenants, NULL for everyone else.
  - `provision_tenant` recreated (same 9-arg signature) with the
    desi template block at the end — inside the function, so the
    template applies in the SAME transaction as provisioning. A
    template tenant can never be half-applied.
  - `platform_list_tenants()` recreated (DROP + CREATE, 035's
    pattern) adding the `template` column. Note: 011's definition
    was superseded by 035 — 035 is the latest.
- Canonical TS preset: `apps/app/lib/desi-template.ts`
  (`DESI_TEMPLATE_FEATURES_ON/OFF`, settings, service charge,
  floor/tables, `desiTemplateLabel` / `isDesiTemplate`). The SQL
  must mirror these constants; `apps/app/lib/desi-template.test.ts`
  pins them (12 tests).
- Route change: `POST /api/platform/tenants` SKIPS
  `seedBusinessTypeOffRows` when `businessType ===
  'desi_restaurant'` — that seeder would write `desi_special_orders`
  + `desi_buffet` OFF and flip the template's ON rows back off.
  Other types keep existing behaviour.
- Platform UI: TenantDetail "Subscription & scale" card shows a
  read-only **Template** row next to Business type —
  "Desi Restaurant template" when `tenant.template ===
  'desi_restaurant'`, else "—". Wired through `PlatformTenantRow`
  (`packages/db/src/index.ts`) from `platform_list_tenants()`.

## Feature rows — exactly 24 (KKR's live rows)

| Feature | Template | Source |
|---|---|---|
| accounting | ON | KKR row enabled=true |
| ai | ON | KKR row enabled=true |
| customers | ON | KKR row enabled=true |
| desi_buffet | ON | KKR row enabled=true (see note) |
| desi_signature | ON | KKR row enabled=true |
| desi_special_orders | ON | KKR row enabled=true (see note) |
| desi_kitchen_sections | ON | KKR row enabled=true |
| desi_till_layout | ON | KKR row enabled=true |
| feedback | ON | KKR row enabled=true |
| inventory | ON | KKR row enabled=true |
| kds | ON | KKR row enabled=true |
| loyalty | ON | KKR row enabled=true |
| online_store | ON | KKR row enabled=true |
| payroll | ON | KKR row enabled=true |
| promotions | ON | KKR row enabled=true |
| reports | ON | KKR row enabled=true |
| reservations | ON | KKR row enabled=true |
| rider | ON | KKR row enabled=true |
| staff_self_orders | ON | KKR row enabled=true |
| waiter | ON | KKR row enabled=true |
| retail_catalog | OFF | KKR row enabled=false |
| retail_counter | OFF | KKR row enabled=false |
| udhaar | OFF | KKR row enabled=false |
| wholesale | OFF | KKR row enabled=false |

Note on `desi_buffet` + `desi_special_orders`: `lib/feature-keys.ts`
calls them "registered-only Phase 2 keys" and
`offRowsForBusinessType('desi_restaurant')` seeds them OFF for a
plain desi tenant — but KKR's live rows have them ON. **KKR's live
rows win**; the template writes them ON like KKR.

`desi_section_inventory` has **NO row** in KKR
(absence-means-enabled for desi) — the template writes **no row**
for it either.

## Settings defaults

| Setting | Template value | Source |
|---|---|---|
| kitchen_mode | `paper` | KKR verified |
| charges_dine_in_only | `true` | KKR verified |
| desi_sticky_panel | `true` | column default true; set explicitly |
| currency_code / currency_symbol | `PKR` / `Rs` | provision default |
| receipt_paper_width_mm | `80` | KKR verified |
| brand_color | NULL (code default #F97316) | deliberately unset — do NOT write #0f766e or #b45309 |

## Service charge — exactly one row

| Field | Value |
|---|---|
| name | `Service Charge` |
| charge_type | `percent` |
| value_percent | `8.000` |
| applies_to | `all` |
| is_active | `true` |
| sort_order | `0` |

Verified identical in KKR's DB and the shared DB. Inserted only if
the tenant has no service charge yet.

## Tax profiles — NONE seeded

KKR has **ZERO** `tax_profiles` rows in both its own DB and the
shared DB (its receipts show tax 0). The template seeds no tax
profile. No GST 18% row is invented — an earlier spec draft
mentioned GST 18%, but KKR's own rows prove it has no GST profile.

## Day-one dining structure

- ONE floor `Main Hall` (sort_order 0) on the Main Branch.
- 4 tables `T1`–`T4` on it (4 seats each, sort_order 0–3).
- KKR itself has 3 floors / 8 tables (Main Hall, Family Hall,
  Outdoor) — the template seeds only the generic minimum.
- No menu items, categories, prices, suppliers or KKR data seeded.

## Scope — creation only

The template applies **at creation only** (`provision_tenant`).
The business-type SWITCH route
(`POST /api/platform/tenants/[id]/business-type`) is unchanged —
switching an existing tenant to `desi_restaurant` does NOT apply
the template (it keeps the existing `seedBusinessTypeOffRows`
behaviour: retail keys OFF + Phase 2 desi keys OFF).

## Discrepancies recorded (NOT fixed — out of scope)

1. **brand_color divergence:** KKR's own DB has `brand_color
   #0f766e` while the shared DB's `kkrrestaurant` row has `#b45309`
   (the owner's Oct 21 change). The cutover restore did not carry
   it. The template leaves `brand_color` NULL (code default
   #F97316) and does not pick a side.
2. **No GST profile:** KKR has no GST profile, so "GST 18%" is not
   KKR-derived. The template seeds none; a tenant that needs GST
   adds its own tax profile after onboarding.

## Verification (staging)

See the staging report in the delivery message: tenant
`desi-template-e2e` created via the platform API, 20 features
effective ON + 4 retail OFF, settings defaults present, till opens,
one test order paid with figures tied to the paisa, restaurant +
retail regression unchanged. Tenant suspended afterwards.
