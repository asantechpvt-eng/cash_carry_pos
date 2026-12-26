"use client";

// Evening leftover / spoilage write-off (164, Bakery P1) — the
// closing screen: what finished goods are still on the shelf, and
// write them off with a reason. A write-off deducts the batch
// through the adjustment ledger and records the reason; the bake
// plan reads on-hand stock, so a write-off lowers tomorrow's
// suggestion — the loop learns.

import { useCallback, useEffect, useState } from "react";
import { apiGet, apiPost, errorText } from "@/lib/client";
import { BakeryPopup } from "@/lib/bakery-popup";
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
  const [popupError, setPopupError] = useState<string | null>(null);
  // The write-off is entered in a popup on this page — no inline
  // form in the shelf table.
  const [writeoffRow, setWriteoffRow] = useState<ShelfRow | null>(null);
  const [woQty, setWoQty] = useState("");
  const [woReason, setWoReason] = useState("Unsold");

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

  async function writeOff() {
    const row = writeoffRow;
    if (!row) return;
    const q = Number(woQty);
    if (!q || q <= 0) {
      setPopupError(`Write off how much ${row.productName}? Enter a quantity first.`);
      return;
    }
    if (q > row.qtyOnHand) {
      setPopupError(`Only ${fmtQty(row.qtyOnHand)} ${row.baseUnit} of ${row.productName} is left — write off that much or less.`);
      return;
    }
    const r = woReason.trim();
    if (!r) {
      setPopupError("A write-off needs a reason.");
      return;
    }
    setPopupError(null);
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
      setWriteoffRow(null);
      setWoQty("");
      await load();
    } catch (e2) {
      setPopupError(errorText(e2, "Could not write off the leftovers"));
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
        subtitle="Simple steps: check what is left on the shelf, then write it off with a reason. Tomorrow's bake plan learns from it."
        back="sidebar"
      />
      <div className="mb-3 flex flex-wrap items-end gap-3">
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
        {[
          { label: "Products on shelf", value: String(shelf.length) },
          { label: "Written off today", value: String(writeoffs.length) },
        ].map((st) => (
          <div key={st.label} className="rounded-xl border border-line bg-panel px-3 py-2">
            <span className="text-xs text-muted">{st.label}: </span>
            <span className="text-sm font-bold">{st.value}</span>
          </div>
        ))}
      </div>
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
                      <th className={thCls}>Action</th>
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
                            <button
                              type="button"
                              className={btnCls}
                              disabled={busy}
                              onClick={() => {
                                setWriteoffRow(row);
                                setWoQty("");
                                setWoReason("Unsold");
                                setPopupError(null);
                              }}
                            >
                              Write off
                            </button>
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

      {writeoffRow ? (
        <BakeryPopup
          title={`Write off — ${writeoffRow.productName}`}
          subtitle={`${fmtQty(writeoffRow.qtyOnHand)} ${writeoffRow.baseUnit} left on the shelf${writeoffRow.batchNo ? ` · batch ${writeoffRow.batchNo}` : ""}. The batch is deducted from stock.`}
          onClose={() => setWriteoffRow(null)}
          onSubmit={() => void writeOff()}
          submitLabel="Write off"
          busy={busy}
          error={popupError}
        >
          <div className="grid gap-3">
            <Field label="Quantity to write off">
              <input
                type="number"
                min={0.001}
                step="0.001"
                max={writeoffRow.qtyOnHand}
                className={inputCls}
                placeholder="Qty"
                value={woQty}
                onChange={(e) => setWoQty(e.target.value)}
                aria-label={`Quantity to write off for ${writeoffRow.productName}`}
              />
            </Field>
            <Field label="Reason">
              <select
                className={selectCls}
                value={woReason}
                onChange={(e) => setWoReason(e.target.value)}
                aria-label={`Reason for ${writeoffRow.productName}`}
              >
                {REASONS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        </BakeryPopup>
      ) : null}
    </div>
  );
}
