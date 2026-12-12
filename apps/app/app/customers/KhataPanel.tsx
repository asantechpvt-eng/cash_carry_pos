"use client";

// Khata panel (Phase 9, M13) — inside the customer detail: the live
// balance (computed from entries, never stored), the full statement
// with a running balance, and the two manual actions — add a due
// (udhaar) or record a wasooli (payment). Order-linked dues written by
// the till appear here too, labelled with their order number.

import { useCallback, useEffect, useState } from "react";
import { api, apiGet, errorText } from "@/lib/client";
import type { KhataEntryRow } from "@/lib/client-accounting";
import { formatPaisa } from "@/lib/money";
import { Pill, btnCls, btnGhostCls } from "../components/ui";

interface KhataData {
  entries: KhataEntryRow[];
  balance_paisa: number;
}

export default function KhataPanel({
  customerId,
  onError,
}: {
  customerId: string;
  onError: (e: string | null) => void;
}) {
  const [data, setData] = useState<KhataData | null>(null);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = await apiGet<KhataData>(`/api/customers/${customerId}/khata`);
      setData(d);
    } catch (e) {
      onError(errorText(e, "Failed to load credit ledger"));
    }
  }, [customerId, onError]);
  useEffect(() => { void load(); }, [load]);

  async function add(kind: "due" | "payment") {
    if (!amount) { onError("Enter an amount first"); return; }
    setBusy(true);
    onError(null);
    try {
      await api(`/api/customers/${customerId}/khata`, {
        method: "POST",
        body: JSON.stringify({ kind, amount, note: note || null }),
      });
      setAmount("");
      setNote("");
      await load();
    } catch (e) {
      onError(errorText(e, "Credit entry failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-5 border-t border-line pt-4">
      <p className="text-sm font-medium">
        Credit ledger
        {data && (
          <span className="ml-2"><Pill tone={data.balance_paisa > 0 ? "violet" : "green"}>{data.balance_paisa > 0 ? `Due: ${formatPaisa(data.balance_paisa)}` : "Settled — nothing due"}</Pill></span>
        )}
      </p>
      {data && data.entries.length > 0 ? (
        <ul className="mt-2 max-h-56 space-y-1 overflow-y-auto text-sm">
          {[...data.entries].reverse().map((e) => (
            <li key={e.id} className="-mx-2 flex items-baseline justify-between gap-2 rounded-lg px-2 py-1 transition-colors duration-150 hover:bg-raised/45">
              <span>
                <span className={e.kind === "due" ? "font-medium text-violet-300" : "font-medium text-emerald-300"}>
                  {e.kind === "due" ? "Due" : "Payment received"}
                </span>{" "}
                {formatPaisa(e.amount_paisa)}
                <span className="text-muted">
                  {" "}· {new Date(e.created_at).toLocaleDateString()}
                  {e.order_number ? ` · order #${e.order_number}` : ""}
                  {e.note ? ` · ${e.note}` : ""}
                </span>
              </span>
              <span className="tnum text-muted">{formatPaisa(e.running_balance_paisa)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-sm text-faint">No credit entries yet.</p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input
          className="w-32 rounded-xl border border-line bg-inset px-3 py-2 text-sm text-ink field-inset outline-none transition duration-200 placeholder:text-faint hover:border-line2 field-focus focus:ring-2"
          placeholder="Amount (Rs)"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        <input
          className="w-48 rounded-xl border border-line bg-inset px-3 py-2 text-sm text-ink field-inset outline-none transition duration-200 placeholder:text-faint hover:border-line2 field-focus focus:ring-2"
          placeholder="Note (optional)"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <button className={btnCls} disabled={busy} onClick={() => void add("due")}>Add due</button>
        <button className={btnGhostCls} disabled={busy} onClick={() => void add("payment")}>Record payment</button>
      </div>
      <p className="mt-1 text-xs text-faint">
        Manual entries journal immediately (Credit Receivable in the books); dues from till sales on a
        credit method arrive here automatically.
      </p>
    </div>
  );
}
