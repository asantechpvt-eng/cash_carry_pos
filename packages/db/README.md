# @asantech/db

All database access for AsanTech POS goes through this package.

**Will live here:**

- PostgreSQL connection pool (single place that reads `DATABASE_URL`).
- **Tenant session context:** every request runs inside a transaction that sets the
  current tenant (e.g. `SET LOCAL app.tenant_id = ...`), which is what the Row Level
  Security policies in `infra/db/init/001_schema_v1.sql` will check once the
  Phase 0 placeholder policies are tightened with the auth layer. Tenant isolation
  is enforced by the database itself — an app bug cannot leak another
  restaurant's data.
- Migration runner / helpers (schema source of truth stays in `infra/db/init/`).
- Shared row types for the core tables (tenants, branches, users, roles, audit).

**Rules:**

- No raw SQL strings scattered in apps — queries live here or in migrations.
- The database port is never published outside the Docker network; this package
  only ever connects internally (`db:5432`).
- audit_log writes are append-only; nothing in this package updates or deletes them.
