# Cash & Carry POS

Standalone Cash & Carry point-of-sale software (Asan POS — Billing + Inventory
Management), extracted from the AsanTech POS monorepo on Dec 6, 2026
(source commit `2f3176a8`, the verified live cashcarry tip).

Includes: retail counter (Classic + Cards), products, stock & batches, GRN
(purchases), sales & returns, customer/supplier ledgers, reports hub,
payroll & HR, settings, premium login + PIN, Alkareem branding assets,
thermal slip printing, multi-counter realtime sync.

## Stack

- Next.js 16 / React 19 / TypeScript (`apps/app`)
- Socket.IO realtime service (`apps/realtime`)
- PostgreSQL with Row Level Security (`packages/db`, migrations in `infra/db/init/`)
- Docker Compose single-shop stack (`docker-compose.cashcarry.yml`)

## Fresh setup (new server)

1. Install Docker + Docker Compose.
2. Copy `.env.example` to `.env` and fill in real values:
   - `POSTGRES_PASSWORD` — database superuser password
   - `POS_APP_PASSWORD` — low-privilege app role password (the app connects as `pos_app`)
   - `DATABASE_URL_APP` — `postgres://pos_app:<POS_APP_PASSWORD>@db:5432/<db>`
   - `AUTH_SECRET` — long random string (`openssl rand -hex 32`)
   - `REALTIME_PUBLISH_KEY` / `NEXT_PUBLIC_REALTIME_URL` — realtime service key + public URL
   - `CASHCARRY_DATABASE_URL_APP` — same as `DATABASE_URL_APP` (used by the cashcarry compose file)
3. Start the stack (migrations in `infra/db/init/` run automatically on a fresh database):

   ```bash
   docker compose -p cash-carry-pos -f docker-compose.cashcarry.yml up -d --build
   ```

4. Create the first shop + owner user (seed script pattern in `scripts/seed.mjs`):
   insert one `tenants` row (`business_type = 'department_store'`), one branch,
   one `owner` role, one user + `user_credentials` (bcrypt password + PIN hashes).
5. Open the app, log in with the owner email/password, then enter the PIN.
   The retail counter is at `/retail/counter`.

## Local development

```bash
npm ci
# point DATABASE_URL_APP at a local Postgres with migrations applied, then:
npm run dev --workspace @asantech/app
```

## Tests

```bash
npm test --workspace @asantech/app   # lib unit tests (node --test)
npx tsc --noEmit                     # in apps/app
npm run build --workspace @asantech/app
```

## Notes

- Restaurant-only screens (KDS, waiter, rider, menu, reservations, till,
  restaurant orders, storefront, bakery pages) were removed in this
  extraction. The shared platform core (auth, tenancy, RLS, billing) is kept.
- Never commit `.env` — only `.env.example` (placeholders) is in git.
