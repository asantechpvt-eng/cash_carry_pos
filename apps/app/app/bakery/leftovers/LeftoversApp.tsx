"use client";

// Evening leftover / spoilage write-off (164, Bakery P1) — the
// closing screen: what finished goods are still on the shelf, and
// write them off with a reason. A write-off deducts the batch
// through the adjustment ledger and records the reason; the bake
// plan reads on-hand stock, so a write-off lowers tomorrow's
// suggestion — the loop learns.

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { apiGet, apiPost, errorText } from "@/lib/client";
import {
  Card,
  EmptyNote,
  ErrorBox,
  Field,
  PageHeader,
  btnCls,
  inputCls,
  selectCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
} from "../../components/ui";

interface ShelfRow {
  productId: string;
  productName: string;
  batchId: string | null;
  batchNo: string | null;
  expiryDate: string | null;
  qtyOnHand: number;
  baseUnit: string;
  locationName: string;
}

interface WriteoffRow {
  id: string;
  writeoffDate: string;
  productId: string;
  productName: string;
  batchId: string | null;
  qty: number;
  reason: string;
  createdAt: string | null;
}

const REASONS = ["Stale", "Damaged", "Expired", "Unsold", "Other"];

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function fmtQty(q: number): string {
  return Number.isInteger(q) ? String(q) : q.toFixed(2).replace(/\.?0+$/, "");
}

export default function LeftoversApp() {
  const [date, setDate] = useState(today());
  const [shelf, setShelf] = useState<ShelfRow[]>([]);
  const [writeoffs, setWriteoffs] = useState<WriteoffRow[]>([]);
  const [leftoverEnabled, setLeftoverEnabled] = useState(true);
  const [search, setSearch] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [reason, setReason] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setError(null);
    try {
      const data = await apiGet<{
        date: string;
        leftoverEnabled: boolean;
        shelf: ShelfRow[];
        writeoffs: WriteoffRow[];
      }>(`/api/bakery/leftovers?date=${date}`);
      setShelf(data.shelf);
      setWriteoffs(data.writeoffs);
      setLeftoverEnabled(data.leftoverEnabled);
    } catch (e) {
      setError(errorText(e, "Could not load the leftovers"));
    } finally {
      setLoaded(true);
    }
  }, [date]);

  useEffect(() => {
    load();
  }, [load]);

  async function writeOff(row: ShelfRow, e: FormEvent) {
    e.preventDefault();
    const key = row.batchId ?? row.productId;
    const q = Number(qty[key] ?? "");
    if (!q || q <= 0) {
      setError(`Write off how much ${row.productName}? Enter a quantity first.`);
      return;
    }
    if (q > row.qtyOnHand) {
      setError(`Only ${fmtQty(row.qtyOnHand)} ${row.baseUnit} of ${row.productName} is left — write off that much or less.`);
      return;
    }
    const r = (reason[key] ?? "Unsold").trim();
    if (!r) {
      setError("A write-off needs a reason.");
      return;
    }
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await apiPost("/api/bakery/leftovers", {
        writeoffDate: date,
        productId: row.productId,
        batchId: row.batchId,
        qty: q,
        reason: r,
      });
      setNotice(
        `${fmtQty(q)} ${row.baseUnit} of ${row.productName} written off (${r}) — tomorrow's bake plan will suggest less.`,
      );
      setQty((m) => ({ ...m, [key]: "" }));
      await load();
    } catch (e2) {
      setError(errorText(e2, "Could not write off the leftovers"));
    } finally {
      setBusy(false);
    }
  }

  const q = search.trim().toLowerCase();
  const visible = shelf.filter(
    (s) => q === "" || s.productName.toLowerCase().includes(q),
  );

  return (
    <div className="retail-neat retail-fit">
      <PageHeader
        title="Leftovers"
        subtitle="Evening closing: what is left on the shelf, and write it off with a reason."
        back={{ href: "/retail/dashboard", label: "Dashboard" }}
      />
      <div className="retail-scroll">
      <ErrorBox error={error} />
      {notice && (
        <div className="mb-4 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700">
          {notice}
        </div>
      )}
      {!loaded ? (
        <EmptyNote>Loading…</EmptyNote>
      ) : !leftoverEnabled ? (
        <Card title="Leftover write-off is switched off">
          <p className="text-sm text-ink2">
            Leftover write-off is switched off. Switch it on in Bakery
            Settings to close the day here.
          </p>
        </Card>
      ) : (
        <>
          <Card title="Left on the shelf">
            <div className="mb-4 flex flex-wrap items-end gap-3">
              <Field label="Closing day">
                <input
                  type="date"
                  className={inputCls}
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                />
              </Field>
              <Field label="Find a product">
                <input
                  type="search"
                  className={inputCls}
                  placeholder="Search the shelf…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </Field>
            </div>
            {visible.length === 0 ? (
              <EmptyNote>
                Nothing left on the shelf — everything sold, or nothing was
                baked today.
              </EmptyNote>
            ) : (
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Product</th>
                      <th className={thCls}>Batch / expiry</th>
                      <th className={thNumCls}>Left on shelf</th>
                      <th className={thCls}>Write off — quantity + reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((row) => {
                      const key = row.batchId ?? row.productId;
                      return (
                        <tr key={key} className={trCls}>
                          <td className={tdCls}>
                            <div className="font-medium">{row.productName}</div>
                            <div className="text-xs text-ink2">{row.locationName}</div>
                          </td>
                          <td className={tdCls}>
                            {row.batchNo ?? "—"}
                            {row.expiryDate && (
                              <div className="text-xs text-ink2">
                                Expires {row.expiryDate}
                                {row.expiryDate <= date ? " — expired" : ""}
                              </div>
                            )}
                          </td>
                          <td className={tdNumCls}>
                            {fmtQty(row.qtyOnHand)} {row.baseUnit}
                          </td>
                          <td className={tdCls}>
                            <form
                              onSubmit={(e) => writeOff(row, e)}
                              className="flex items-center gap-2"
                            >
                              <input
                                type="number"
                                min={0.001}
                                step="0.001"
                                max={row.qtyOnHand}
                                className={`${inputCls} w-24 text-right`}
                                placeholder="Qty"
                                value={qty[key] ?? ""}
                                onChange={(e) =>
                                  setQty((m) => ({ ...m, [key]: e.target.value }))
                                }
                                aria-label={`Quantity to write off for ${row.productName}`}
                              />
                              <select
                                className={selectCls}
                                value={reason[key] ?? "Unsold"}
                                onChange={(e) =>
                                  setReason((m) => ({ ...m, [key]: e.target.value }))
                                }
                                aria-label={`Reason for ${row.productName}`}
                              >
                                {REASONS.map((r) => (
                                  <option key={r} value={r}>
                                    {r}
                                  </option>
                                ))}
                              </select>
                              <button type="submit" className={btnCls} disabled={busy}>
                                Write off
                              </button>
                            </form>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <p className="mt-3 text-sm text-ink2">
              A write-off is a new record with a reason — history is never
              edited. The batch is deducted from stock, so tomorrow&apos;s bake
              plan suggests less.
            </p>
          </Card>

          <Card title="Written off today">
            {writeoffs.length === 0 ? (
              <EmptyNote>Nothing written off on {date} yet.</EmptyNote>
            ) : (
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Product</th>
                      <th className={thNumCls}>Quantity</th>
                      <th className={thCls}>Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {writeoffs.map((w) => (
                      <tr key={w.id} className={trCls}>
                        <td className={tdCls}>{w.productName}</td>
                        <td className={tdNumCls}>{fmtQty(w.qty)}</td>
                        <td className={tdCls}>{w.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
      </div>
    </div>
  );
}
