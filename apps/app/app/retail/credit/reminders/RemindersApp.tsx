"use client";

// Udhaar Reminders (owner Dec 8, 2026) — every khata customer who
// owes, with their due date, status and last reminder, plus a
// one-click WhatsApp reminder (wa.me only — the owner decided
// Nov 30: no API, no automatic sending; the cashier taps and
// sends it himself). "Reminded on" comes from the server log, so
// the same customer is never chased twice by accident.
//
// Due date rule (lib/retail-khata-reminders): the OLDEST unpaid
// bill's date + the tenant's due window (default 30 days,
// changeable below by owner/supervisor). A payment settles the
// oldest bills first, so the oldest surviving bill is the balance
// the reminder chases.
import { useCallback, useEffect, useMemo, useState } from "react";
import { usePagedRows } from "../../components/PagedList";
import { apiGet, apiPatch, apiPost, errorText } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import {
  buildKhataReminderMessage,
  khataAgePhrase,
  waLink,
} from "@/lib/retail-whatsapp";
import {
  filterReminderRows,
  type KhataReminderRow,
  type ReminderStatus,
} from "@/lib/retail-khata-reminders";
import {
  Card,
  EmptyNote,
  ErrorBox,
  PageHeader,
  Pill,
  btnCls,
  btnGhostCls,
  inputCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
} from "../../../components/ui";

interface RemindersData {
  dueDays: number;
  today: string;
  rows: KhataReminderRow[];
  totalOutstandingPaisa: number;
  overdueCount: number;
  dueTodayCount: number;
  dueSoonCount: number;
}

const STATUS_LABELS: { id: ReminderStatus | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "overdue", label: "Overdue" },
  { id: "due_today", label: "Due today" },
  { id: "due_soon", label: "Due soon" },
  { id: "upcoming", label: "Upcoming" },
];

function formatPktDate(iso: string | null): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Karachi",
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(new Date(iso));
}

function statusPill(row: KhataReminderRow) {
  if (row.status === "overdue") {
    return <Pill tone="red">Overdue {-row.days_until_due}d</Pill>;
  }
  if (row.status === "due_today") return <Pill tone="amber">Due today</Pill>;
  if (row.status === "due_soon") {
    return <Pill tone="amber">Due in {row.days_until_due}d</Pill>;
  }
  return <Pill tone="neutral">Due in {row.days_until_due}d</Pill>;
}

export default function RemindersApp() {
  const [data, setData] = useState<RemindersData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [status, setStatus] = useState<ReminderStatus | "all">("all");
  const [query, setQuery] = useState("");
  const [tenantName, setTenantName] = useState("");
  const [canEditDueDays, setCanEditDueDays] = useState(false);
  const [dueDaysInput, setDueDaysInput] = useState("");
  const [savingDueDays, setSavingDueDays] = useState(false);
  const [markingId, setMarkingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await apiGet<RemindersData>("/api/retail/credit/reminders");
      setData(d);
      setDueDaysInput(String(d.dueDays));
      setError(null);
    } catch (e) {
      setError(errorText(e, "The reminders could not be loaded."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    fetch("/api/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.tenant?.name) setTenantName(d.tenant.name);
        if (d?.role === "owner" || d?.role === "supervisor") setCanEditDueDays(true);
      })
      .catch(() => {});
  }, [load]);

  const rows = useMemo(
    () => (data ? filterReminderRows(data.rows, status, query) : []),
    [data, status, query],
  );

  const counts = useMemo(() => {
    const all = data?.rows ?? [];
    return {
      all: all.length,
      overdue: all.filter((r) => r.status === "overdue").length,
      due_today: all.filter((r) => r.status === "due_today").length,
      due_soon: all.filter((r) => r.status === "due_soon").length,
      upcoming: all.filter((r) => r.status === "upcoming").length,
    };
  }, [data]);

  // The age phrase the WhatsApp message carries comes from the
  // same FIFO lot the due date does: oldest lot age = due window
  // minus days-until-due — never a day count the ledger doesn't
  // support.
  function reminderLinkFor(row: KhataReminderRow): string | null {
    if (!data || row.outstanding_paisa <= 0) return null;
    const lotAgeDays = data.dueDays - row.days_until_due;
    return waLink(
      row.phone,
      buildKhataReminderMessage({
        shopName: tenantName || "our shop",
        customerName: row.name,
        outstandingPaisa: row.outstanding_paisa,
        agePhrase: khataAgePhrase({
          over60: lotAgeDays > 60 ? row.outstanding_paisa : 0,
          days31to60: lotAgeDays > 30 && lotAgeDays <= 60 ? row.outstanding_paisa : 0,
        }),
        dueDate: row.due_date,
      }),
    );
  }

  async function markReminded(row: KhataReminderRow) {
    if (markingId) return;
    setMarkingId(row.customer_id);
    try {
      await apiPost("/api/retail/credit/reminders", { customerId: row.customer_id });
      setNotice(`Reminder logged for ${row.name}.`);
      await load();
    } catch (e) {
      setError(errorText(e, "The reminder could not be logged. The WhatsApp message still opened — tap Send Reminder again if needed."));
    } finally {
      setMarkingId(null);
    }
  }

  async function saveDueDays() {
    const days = Number(dueDaysInput);
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      setError("Due days must be a whole number from 1 to 365.");
      return;
    }
    setSavingDueDays(true);
    try {
      const d = await apiPatch<{ dueDays: number }>("/api/retail/credit/reminders", {
        dueDays: days,
      });
      setNotice(`Due window saved: ${d.dueDays} days. Due dates updated.`);
      setError(null);
      await load();
    } catch (e) {
      setError(errorText(e, "The due window could not be saved."));
    } finally {
      setSavingDueDays(false);
    }
  }

  const rowsPaging = usePagedRows(rows ?? []);
  return (
    <div className="retail-neat retail-fit">
      <PageHeader
        title="Credit Reminders"
        subtitle="Customers who owe, with their due date. Due date = oldest unpaid bill date + due days. Overdue customers are on top — tap Send Reminder and WhatsApp opens with the message ready."
        back="sidebar"
        tone="light"
        actions={
          <a href="/retail/credit" className={btnGhostCls}>
            Customer
          </a>
        }
      />

      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {notice ? (
        <p className="mb-4 flex items-start justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 shadow-sm">
          <span className="min-w-0 flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss">
            ×
          </button>
        </p>
      ) : null}

      {loading ? (
        <EmptyNote>Loading reminders…</EmptyNote>
      ) : !data ? (
        <EmptyNote>The reminders could not be loaded.</EmptyNote>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <Pill tone="red">Overdue {data.overdueCount}</Pill>
            <Pill tone="amber">Due today {data.dueTodayCount}</Pill>
            <Pill tone="amber">Due soon {data.dueSoonCount}</Pill>
            <Pill tone="neutral">
              {data.rows.length} owing · Total {formatPaisa(data.totalOutstandingPaisa)}
            </Pill>
          </div>

          <Card
            title="Due window"
            action={
              canEditDueDays ? (
                <span className="flex items-center gap-2">
                  <input
                    className={inputCls}
                    style={{ width: 90 }}
                    type="number"
                    min={1}
                    max={365}
                    value={dueDaysInput}
                    onChange={(e) => setDueDaysInput(e.target.value)}
                    aria-label="Due days"
                  />
                  <span className="text-sm text-muted">days after a credit sale</span>
                  <button
                    type="button"
                    className={btnCls}
                    disabled={savingDueDays}
                    onClick={() => void saveDueDays()}
                  >
                    {savingDueDays ? "Saving…" : "Save"}
                  </button>
                </span>
              ) : (
                <span className="text-sm text-muted">
                  Due {data.dueDays} days after a credit sale (owner or supervisor can change this)
                </span>
              )
            }
          >
            <div className="flex flex-wrap items-center gap-2">
              {STATUS_LABELS.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={status === s.id ? btnCls : btnGhostCls}
                  onClick={() => setStatus(s.id)}
                >
                  {s.label} ({counts[s.id]})
                </button>
              ))}
              <input
                className={inputCls}
                style={{ minWidth: 220, flex: 1 }}
                type="search"
                placeholder="Search name or phone…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Search customers"
              />
            </div>
          </Card>

          <div className="mt-4">
            {rows.length === 0 ? (
              <EmptyNote>
                {data.rows.length === 0
                  ? "Nobody owes anything right now — no reminders needed."
                  : "No customers match this filter."}
              </EmptyNote>
            ) : (
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Customer</th>
                      <th className={thCls}>Phone</th>
                      <th className={thNumCls}>Outstanding</th>
                      <th className={thCls}>Due date</th>
                      <th className={thCls}>Status</th>
                      <th className={thCls}>Reminded on</th>
                      <th className={thCls}>Reminder</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rowsPaging.paged.map((row) => {
                      const link = reminderLinkFor(row);
                      return (
                        <tr key={row.customer_id} className={trCls}>
                          <td className={tdCls}>{row.name}</td>
                          <td className={tdCls}>{row.phone}</td>
                          <td className={tdNumCls}>{formatPaisa(row.outstanding_paisa)}</td>
                          <td className={tdCls}>{row.due_date}</td>
                          <td className={tdCls}>{statusPill(row)}</td>
                          <td className={tdCls}>{formatPktDate(row.last_reminded_at)}</td>
                          <td className={tdCls}>
                            {link ? (
                              <a
                                className={btnGhostCls}
                                href={link}
                                target="_blank"
                                rel="noreferrer"
                                onClick={() => void markReminded(row)}
                              >
                                {markingId === row.customer_id ? "Logging…" : "Send Reminder"}
                              </a>
                            ) : (
                              <span className="text-xs text-faint">No WhatsApp number</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              {rowsPaging.pager}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
