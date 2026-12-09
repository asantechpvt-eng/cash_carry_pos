// Customers — the ONE customer database shared by the till and the back
// office (Guarantee #8). The competitor failure this kills: a customer
// created in the back office could not be found at the POS by phone.
//
// Phone model: the number is stored as typed (`phone`) plus a normalized
// form (`phone_normalized`): digits only, in international format without
// the '+'. Pakistan numbers typed as 0300 1234567, 923001234567 or
// +92-300-1234567 all normalize to 923001234567 — the same person, one
// record (the database also enforces it with a partial unique index).

/** Digits-only international form, or null when there is nothing usable. */
export function normalizePhone(raw: unknown): string | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  let digits = String(raw).replace(/\D/g, "");
  if (!digits) return null;
  if (digits.startsWith("00")) digits = digits.slice(2);
  // Local Pakistani format: 03xx… -> 923xx…
  if (digits.startsWith("0")) digits = "92" + digits.slice(1);
  return digits.length >= 7 && digits.length <= 15 ? digits : null;
}

/**
 * Search candidates for a typed query: the normalized form plus the raw
 * digit string (so a partial like "300123" or "0300123" still matches the
 * stored 92300123… via substring search).
 */
export function phoneCandidates(query: string): string[] {
  const normalized = normalizePhone(query);
  const rawDigits = query.replace(/\D/g, "");
  const out = new Set<string>();
  if (normalized) out.add(normalized);
  if (rawDigits.length >= 3) out.add(rawDigits);
  if (normalized && normalized.startsWith("92")) out.add(normalized.slice(2));
  return [...out].filter((c) => c.length >= 3);
}

/**
 * Parse an optional date-of-birth payload value (schema 033).
 * Contract, shared by POST (create) and PUT (edit):
 *   undefined / null / ""  -> { ok: true, value: null }  ("not set" on
 *     create; "clear it" on edit — the edit route only calls this when
 *     the key is present, so an absent key leaves the stored DOB alone)
 *   "yyyy-mm-dd"           -> { ok: true, value } when it is a REAL
 *     calendar date, not in the future, and year >= 1900
 *   anything else          -> { ok: false }  (route answers 400
 *     INVALID_DATE_OF_BIRTH)
 * `today` is injectable for tests; it defaults to today's date in the
 * business timezone (Asia/Karachi), compared as yyyy-mm-dd strings
 * (lexicographic order is chronological for this format).
 */
export type DateOfBirthParse = { ok: true; value: string | null } | { ok: false };

export function todayInKarachi(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(now);
}

export function parseDateOfBirth(
  value: unknown,
  today: string = todayInKarachi(),
): DateOfBirthParse {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== "string") return { ok: false };
  const s = value.trim();
  if (!s) return { ok: true, value: null };
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return { ok: false };
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1900) return { ok: false };
  const d = new Date(Date.UTC(year, month - 1, day));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return { ok: false };
  }
  if (s > today) return { ok: false };
  return { ok: true, value: s };
}

export const CUSTOMER_COLUMNS = `
  c.id, c.name, COALESCE(c.phone, '') AS phone, COALESCE(c.phone_normalized, '') AS phone_normalized, c.phone2, c.whatsapp, c.email, c.address, c.city, c.notes,
  c.credit_limit_paisa, c.customer_type, c.is_owner_khata,
  -- (185, Candela completion T2) Discount type + per-customer
  -- override percent + group + member card. The type's name and
  -- percent ride along as subqueries so every surface that reads
  -- CUSTOMER_COLUMNS can resolve the effective discount % with
  -- lib/retail-customer-types.ts (override ?? type ?? 0) without a
  -- second query. customer_type above stays the RATE type (039).
  c.customer_type_id, c.discount_percent, c.group_name, c.card_no,
  (SELECT t.name FROM retail_customer_types t WHERE t.id = c.customer_type_id) AS customer_type_name,
  (SELECT t.discount_percent FROM retail_customer_types t WHERE t.id = c.customer_type_id) AS type_discount_percent,
  c.date_of_birth::text AS date_of_birth,
  c.merged_into_id, c.is_active, c.created_at, c.updated_at,
  (SELECT count(*)::int FROM orders o
    WHERE o.customer_id = c.id AND o.status NOT IN ('voided', 'rejected')) AS total_orders,
  (SELECT COALESCE(sum(o.grand_total_paisa), 0)::int FROM orders o
    WHERE o.customer_id = c.id AND o.status = 'paid') AS total_spent_paisa,
  -- (DoE Train B, Nov 2026) Receivable display fix: the restaurant
  -- khata is NOT the retail outstanding. Retail credit lives
  -- in credit_transactions (039) — a credit sale / opening raises
  -- it, a payment (stored negative) lowers it, so SUM(amount_paisa)
  -- is the outstanding (lib/retail-credit.ts: outstanding =
  -- SUM(amount_paisa)). The counter header read only the khata
  -- column, so a retail customer with Rs 12,540 outstanding in
  -- credit_transactions showed Rs 0 (0 khata rows). The balance is
  -- now khata + retail credit, tenant-aware by construction:
  -- restaurant tenants have no credit_transactions rows (the sum
  -- is 0, behaviour unchanged), and retail never writes
  -- khata_entries, so the two sums can never double-count the
  -- same money.
  (SELECT COALESCE(sum(CASE WHEN k.kind = 'due' THEN k.amount_paisa ELSE -k.amount_paisa END), 0)::int
     FROM khata_entries k WHERE k.customer_id = c.id)
  + (SELECT COALESCE(sum(t.amount_paisa), 0)::int
     FROM credit_transactions t WHERE t.customer_id = c.id) AS khata_balance_paisa,
  (SELECT COALESCE(sum(l.points), 0)::int
     FROM loyalty_ledger l WHERE l.customer_id = c.id) AS loyalty_points,
  (SELECT count(*)::int FROM orders o
    WHERE o.customer_id = c.id AND o.status = 'paid') AS paid_visits,
  (SELECT max(o.created_at) FROM orders o
    WHERE o.customer_id = c.id AND o.status = 'paid') AS last_visit_at
`;

// ---------------------------------------------------------------------------
// Canonical customer stats (mandatory-customer build): ONE definition of
// a customer's record, shared by the till recognition strip, the
// Customers page detail and the picker.
//   visits       = count of PAID orders for the customer
//   total spent  = SUM(grand_total_paisa) over PAID orders
//   last visit   = max(created_at) over PAID orders
//   top items    = the customer's most-ordered items across PAID orders
// (total_orders in CUSTOMER_COLUMNS deliberately keeps its older,
// wider meaning — every non-voided order — for the back-office lists.)
// ---------------------------------------------------------------------------

export interface CustomerStats {
  visits: number;
  totalSpentPaisa: number;
  lastVisitAt: string | null;
  topItems: { name: string; qty: number; orders: number }[];
}

export async function fetchCustomerStats(
  client: { query: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> },
  customerId: string,
): Promise<CustomerStats> {
  const agg = await client.query(
    `SELECT count(*)::int AS visits,
            COALESCE(sum(grand_total_paisa), 0)::int AS total_spent_paisa,
            max(created_at) AS last_visit_at
       FROM orders
      WHERE customer_id = $1 AND status = 'paid'`,
    [customerId],
  );
  const top = await client.query(
    `SELECT i.name_snapshot AS name,
            sum(i.qty)::int AS qty,
            count(DISTINCT i.order_id)::int AS orders
       FROM order_items i
       JOIN orders o ON o.id = i.order_id
      WHERE o.customer_id = $1 AND o.status = 'paid'
      GROUP BY i.name_snapshot
      ORDER BY sum(i.qty) DESC, i.name_snapshot ASC
      LIMIT 3`,
    [customerId],
  );
  const row = agg.rows[0] ?? {};
  return {
    visits: Number(row.visits ?? 0),
    totalSpentPaisa: Number(row.total_spent_paisa ?? 0),
    // pg hands timestamptz back as a Date — always emit ISO so API
    // consumers never see a locale Date string.
    lastVisitAt:
      row.last_visit_at instanceof Date
        ? row.last_visit_at.toISOString()
        : row.last_visit_at
          ? String(row.last_visit_at)
          : null,
    topItems: top.rows.map((r) => ({
      name: String(r.name),
      qty: Number(r.qty ?? 0),
      orders: Number(r.orders ?? 0),
    })),
  };
}

/**
 * The recognition decision for the till panel, pure so it is unit-tested:
 * a customer with at least one PAID visit is a REPEAT customer and the
 * sale being rung is visit #(visits + 1); zero paid visits = new.
 */
export function recognitionFromStats(stats: {
  visits: number;
  totalSpentPaisa: number;
  lastVisitAt: string | null;
}): { isRepeat: boolean; nextVisitNo: number } {
  const visits = Math.max(0, Math.floor(stats.visits) || 0);
  return { isRepeat: visits >= 1, nextVisitNo: visits + 1 };
}

// ---------------------------------------------------------------------------
// Offline customer resolution (sync time). An offline till can capture a
// brand-new customer's name (+phone) ON the sale because no customer row
// exists yet — and may not be creatable offline-side at all. When the op
// syncs, the server resolves it deterministically:
//   1. an exact phone match (normalized) on an active, unmerged record
//   2. otherwise CREATE the record (phone present and valid)
//   3. otherwise (no usable phone) an EXACT name match — only when it is
//      unambiguous (exactly one active, unmerged record)
//   4. otherwise UNMATCHED: the sale still books (offline never un-sells);
//      the order stays unlinked and the caller writes an audit event.
// `chooseOfflineCustomerAction` is the pure decision; the resolver below
// runs the queries. customers.phone is NOT NULL in the schema, so a
// record can only be CREATED with a valid phone — that is exactly why
// step 3/4 exist.
// ---------------------------------------------------------------------------

export type OfflineCustomerAction = "phone" | "create" | "name" | "unmatched";

export function chooseOfflineCustomerAction(input: {
  phoneMatchId: string | null;
  validPhone: boolean;
  nameMatchIds: string[];
}): OfflineCustomerAction {
  if (input.phoneMatchId) return "phone";
  if (input.validPhone) return "create";
  if (input.nameMatchIds.length === 1) return "name";
  return "unmatched";
}

export async function resolveOfflineCustomer(
  client: { query: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }> },
  tenantId: string,
  input: { name: string; phone: string | null },
): Promise<{ customerId: string | null; action: OfflineCustomerAction }> {
  const name = input.name.trim();
  const normalized = input.phone ? normalizePhone(input.phone) : null;

  let phoneMatchId: string | null = null;
  if (normalized) {
    const byPhone = await client.query(
      `SELECT id FROM customers
        WHERE phone_normalized = $1 AND is_active = true AND merged_into_id IS NULL
        LIMIT 1`,
      [normalized],
    );
    if (byPhone.rows[0]) phoneMatchId = String(byPhone.rows[0].id);
  }

  let nameMatchIds: string[] = [];
  if (!phoneMatchId && !normalized && name) {
    const byName = await client.query(
      `SELECT id FROM customers
        WHERE lower(name) = lower($1) AND is_active = true AND merged_into_id IS NULL
        LIMIT 2`,
      [name],
    );
    nameMatchIds = byName.rows.map((r) => String(r.id));
  }

  const action = chooseOfflineCustomerAction({
    phoneMatchId,
    validPhone: !!normalized,
    nameMatchIds,
  });
  if (action === "phone") return { customerId: phoneMatchId, action };
  if (action === "name") return { customerId: nameMatchIds[0], action };
  if (action === "create") {
    const inserted = await client.query(
      `INSERT INTO customers (tenant_id, name, phone, phone_normalized)
       VALUES ($1, $2, $3, $4)
       RETURNING id`,
      [tenantId, name || String(input.phone), String(input.phone), normalized],
    );
    return { customerId: String(inserted.rows[0].id), action };
  }
  return { customerId: null, action };
}
