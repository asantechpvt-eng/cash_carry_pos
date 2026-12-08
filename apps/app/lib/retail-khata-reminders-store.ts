// DB access for the Udhaar (khata) reminders list (owner Dec 8, 2026).
// All queries run inside the caller's withTenant transaction, so RLS
// confines every read and write to the caller's tenant. The pure
// rules (due date = oldest unpaid FIFO lot + khata_due_days, status,
// sorting) live in lib/retail-khata-reminders.ts; the outstanding
// itself always comes from lib/retail-credit.ts computeAging — this
// module only moves rows and shapes them for the API.
import type { PoolClient } from "pg";
import { computeAging, todayPktDate } from "@/lib/retail-credit";
import {
  buildKhataReminderRows,
  DEFAULT_KHATA_DUE_DAYS,
  oldestUnpaidLotDate,
  type KhataReminderRow,
  type ReminderCustomer,
} from "@/lib/retail-khata-reminders";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

/** The tenant's due window in days (migration 203 column, default
 *  30 when the tenant never set one). */
export async function fetchKhataDueDays(client: PoolClient): Promise<number> {
  const res = await client.query(
    `SELECT khata_due_days FROM tenant_settings LIMIT 1`,
  );
  const raw = res.rows[0]?.khata_due_days;
  const days = raw === null || raw === undefined ? DEFAULT_KHATA_DUE_DAYS : num(raw);
  return Number.isInteger(days) && days >= 1 && days <= 365
    ? days
    : DEFAULT_KHATA_DUE_DAYS;
}

/** Save the tenant's due window (owner/supervisor only at the API). */
export async function updateKhataDueDays(
  client: PoolClient,
  tenantId: string,
  days: number,
): Promise<number> {
  await client.query(
    `UPDATE tenant_settings SET khata_due_days = $1, updated_at = now()
      WHERE tenant_id = $2`,
    [days, tenantId],
  );
  return days;
}

export interface KhataReminderData {
  dueDays: number;
  today: string;
  rows: KhataReminderRow[];
  /** Totals over the listed rows (customers who owe). */
  totalOutstandingPaisa: number;
  overdueCount: number;
  dueTodayCount: number;
  dueSoonCount: number;
}

/** Every customer who owes, with due date + status + last reminder. */
export async function fetchKhataReminderData(
  client: PoolClient,
): Promise<KhataReminderData> {
  const dueDays = await fetchKhataDueDays(client);
  const today = todayPktDate();
  const customers = await client.query(
    `SELECT id, name, phone FROM customers
      WHERE merged_into_id IS NULL AND is_active = true
      ORDER BY name`,
  );
  const ids = customers.rows.map((r) => r.id as string);
  const byCustomer = new Map<string, { kind: string; amount_paisa: number; created_at: string }[]>();
  if (ids.length > 0) {
    const entries = await client.query(
      `SELECT customer_id, kind, amount_paisa, created_at
         FROM credit_transactions
        WHERE customer_id = ANY($1)
        ORDER BY created_at, id`,
      [ids],
    );
    for (const row of entries.rows) {
      const list = byCustomer.get(row.customer_id as string) ?? [];
      list.push({
        kind: row.kind as string,
        amount_paisa: num(row.amount_paisa),
        created_at: row.created_at as string,
      });
      byCustomer.set(row.customer_id as string, list);
    }
  }
  const lastReminded = new Map<string, string>();
  if (ids.length > 0) {
    const reminded = await client.query(
      `SELECT customer_id, MAX(reminded_at) AS last_reminded_at
         FROM khata_reminders
        WHERE customer_id = ANY($1)
        GROUP BY customer_id`,
      [ids],
    );
    for (const row of reminded.rows) {
      lastReminded.set(
        row.customer_id as string,
        (row.last_reminded_at as Date).toISOString(),
      );
    }
  }
  const reminderCustomers: ReminderCustomer[] = [];
  for (const c of customers.rows) {
    const entries = byCustomer.get(c.id as string) ?? [];
    const outstanding = computeAging(entries).outstandingPaisa;
    if (outstanding <= 0) continue;
    reminderCustomers.push({
      id: c.id as string,
      name: c.name as string,
      phone: c.phone as string,
      outstanding_paisa: outstanding,
      oldest_unpaid_at: oldestUnpaidLotDate(entries),
      last_reminded_at: lastReminded.get(c.id as string) ?? null,
    });
  }
  const rows = buildKhataReminderRows({ customers: reminderCustomers, today, dueDays });
  return {
    dueDays,
    today,
    rows,
    totalOutstandingPaisa: rows.reduce((s, r) => s + r.outstanding_paisa, 0),
    overdueCount: rows.filter((r) => r.status === "overdue").length,
    dueTodayCount: rows.filter((r) => r.status === "due_today").length,
    dueSoonCount: rows.filter((r) => r.status === "due_soon").length,
  };
}

/** Log one reminder sent (WhatsApp one-click). Returns the
 *  reminded_at timestamp the list will show as "Reminded on". */
export async function recordKhataReminder(
  client: PoolClient,
  args: {
    tenantId: string;
    customerId: string;
    remindedBy: string | null;
    outstandingPaisa: number;
    dueDate: string;
  },
): Promise<string> {
  const res = await client.query(
    `INSERT INTO khata_reminders
       (tenant_id, customer_id, reminded_by, outstanding_paisa, due_date, channel)
     VALUES ($1, $2, $3, $4, $5, 'whatsapp')
     RETURNING reminded_at`,
    [
      args.tenantId,
      args.customerId,
      args.remindedBy,
      args.outstandingPaisa,
      args.dueDate,
    ],
  );
  return (res.rows[0].reminded_at as Date).toISOString();
}
