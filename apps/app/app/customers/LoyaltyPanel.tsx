"use client";

// Loyalty panel (Phase 10, M15) — inside the customer detail: the
// points balance (the ledger chain sum — the same figure the till
// checks before a redemption), its paisa value at the tenant's rate,
// and the full history: earns at payment, redemptions at the till,
// and the adjustments a void/refund wrote, each with its note.

import { useCallback, useEffect, useState } from "react";
import { apiGet, errorText } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import { EmptyNote } from "../components/ui";

interface LoyaltyEntry {
  id: string;
  order_id: string | null;
  order_number: number | null;
  kind: "earn" | "redeem" | "adjust";
  points: number;
  balance_after: number;
  note: string | null;
  created_at: string;
}

interface LoyaltyData {
  balance_points: number;
  balance_value_paisa: number;
  settings: {
    enabled: boolean;
    earn_points_per_100rs: number;
    point_value_paisa: number;
    min_redeem_points: number;
  };
  entries: LoyaltyEntry[];
}

export default function LoyaltyPanel({
  customerId,
  onError,
}: {
  customerId: string;
  onError: (e: string | null) => void;
}) {
  const [data, setData] = useState<LoyaltyData | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await apiGet<LoyaltyData>(`/api/customers/${customerId}/loyalty`);
      setData(d);
    } catch (e) {
      onError(errorText(e, "Failed to load loyalty"));
    }
  }, [customerId, onError]);
  useEffect(() => { void load(); }, [load]);

  if (!data) return null;
  return (
    <div className="mt-5 border-t border-line pt-4">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h4 className="font-medium">Loyalty points</h4>
        <span className="tnum text-lg font-semibold">{data.balance_points} pts</span>
        <span className="text-sm text-muted">
          worth {formatPaisa(data.balance_value_paisa)}
          {data.settings.enabled
            ? ` · earns ${data.settings.earn_points_per_100rs} pt per Rs 100 spent`
            : " · loyalty is currently disabled"}
        </span>
      </div>
      {data.entries.length === 0 ? (
        <EmptyNote>No points activity yet — points are earned automatically when this customer pays.</EmptyNote>
      ) : (
        <ul className="mt-2 divide-y divide-line text-sm">
          {data.entries.map((e) => (
            <li key={e.id} className="-mx-2 flex items-center justify-between rounded-lg px-2 py-2 transition-colors duration-150 hover:bg-raised/45">
              <span>
                <span className={e.points >= 0 ? "text-emerald-300" : "text-red-300"}>
                  {e.points >= 0 ? "+" : ""}{e.points} pts
                </span>
                <span className="ml-2 capitalize text-muted">{e.kind}</span>
                {e.order_number !== null && (
                  <span className="text-muted"> · order #{e.order_number}</span>
                )}
                {e.note && <span className="block text-xs text-faint">{e.note}</span>}
              </span>
              <span className="tnum text-muted">
                bal {e.balance_after} · {new Date(e.created_at).toLocaleDateString()}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
