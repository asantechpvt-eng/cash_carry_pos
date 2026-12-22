"use client";

// Sync customization (owner Dec 22, 2026): inside the header
// Sync popup the owner chooses, per category and per direction,
// what syncs between live and this offline main computer.
// Default is everything ON both ways. These switches gate the
// real queue/push/pull paths in the sync worker — never
// UI-only. Only the owner can change them; counters never see
// sync settings. Printer and other per-PC device settings are
// in no category and never sync.

export interface SyncCategorySwitch {
  pull: boolean;
  push: boolean;
}
export type SyncCategorySettings = Record<string, SyncCategorySwitch>;

export const SYNC_CATEGORY_UI: { id: string; label: string; hint: string }[] = [
  { id: "products", label: "Products & Prices", hint: "Products, units, barcodes, branch/customer prices and discount schemes." },
  { id: "stock", label: "Stock", hint: "Stock quantities, batches, locations, adjustments, counts and transfers." },
  { id: "customers", label: "Customers", hint: "Customer records and customer types." },
  { id: "suppliers", label: "Suppliers", hint: "Supplier records." },
  { id: "sales", label: "Sales & Returns", hint: "Bills, bill lines, sale returns and voids from every counter." },
  { id: "purchases", label: "Purchases & Returns", hint: "GRNs (goods received) and purchase returns to suppliers." },
  { id: "money", label: "Expenses, Payments & Ledgers", hint: "Expenses, customer/supplier payments, Head Office, receiving, bank and both ledgers." },
  { id: "users", label: "Users & Permissions", hint: "Users, logins/PINs, roles, permission ticks and salespersons." },
  { id: "settings", label: "Settings & Themes", hint: "Shop settings, theme, slip/label designs, payment methods and tax. Printer stays on this PC." },
  { id: "held", label: "Held Bills & Sessions", hint: "Held bills and counter sessions (open, float and close)." },
];

export function defaultSyncCategories(): SyncCategorySettings {
  const out: SyncCategorySettings = {};
  for (const c of SYNC_CATEGORY_UI) out[c.id] = { pull: true, push: true };
  return out;
}

function Switch({
  on,
  disabled,
  label,
  onToggle,
}: {
  on: boolean;
  disabled: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
      className={`relative h-6 w-11 shrink-0 rounded-full ring-1 transition ${
        on
          ? "bg-gradient-to-r from-[#7d423c] to-[#9c554d] ring-[#bfa06f]/70"
          : "bg-[#e7ddcb] ring-[#d8c9a8]"
      } ${disabled ? "cursor-not-allowed opacity-50" : "hover:brightness-110"}`}
    >
      <span
        className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${
          on ? "left-[22px]" : "left-0.5"
        }`}
      />
    </button>
  );
}

export default function SyncCategories({
  categories,
  pendingByCategory,
  categoryPullAt,
  canEdit,
  onChange,
}: {
  categories: SyncCategorySettings;
  pendingByCategory?: Record<string, number> | null;
  categoryPullAt?: Record<string, string> | null;
  canEdit: boolean;
  onChange: (next: SyncCategorySettings) => void;
}) {
  const set = (id: string, direction: "pull" | "push", value: boolean) => {
    if (!canEdit) return;
    onChange({
      ...categories,
      [id]: { ...(categories[id] ?? { pull: true, push: true }), [direction]: value },
    });
  };
  return (
    <div className="space-y-2">
      <div className="flex items-end justify-between gap-2 px-1">
        <div>
          <h3 className="text-sm font-black text-[#5d3a36]">What syncs</h3>
          <p className="text-xs font-medium text-[#8a6d1f]">
            Choose each category and direction. OFF never loses data —
            waiting work syncs exact when turned back ON.
          </p>
        </div>
        <div className="flex shrink-0 gap-4 text-[10px] font-black uppercase tracking-wide text-[#8a6d1f]">
          <span className="w-11 text-center">Live →<br />Offline</span>
          <span className="w-11 text-center">Offline →<br />Live</span>
        </div>
      </div>
      {!canEdit ? (
        <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900 ring-1 ring-amber-200">
          Only the owner can change sync settings.
        </p>
      ) : null}
      <div className="divide-y divide-[#ead9b0]/70 rounded-2xl bg-white ring-1 ring-[#ead9b0]">
        {SYNC_CATEGORY_UI.map((cat) => {
          const sw = categories[cat.id] ?? { pull: true, push: true };
          const pending = pendingByCategory?.[cat.id] ?? 0;
          const lastPull = categoryPullAt?.[cat.id];
          return (
            <div key={cat.id} className="flex items-center gap-3 px-3.5 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-sm font-extrabold text-[#2b2624]">
                  {cat.label}
                  {pending > 0 ? (
                    <span className="rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-black text-red-700 ring-1 ring-red-200">
                      {pending} waiting
                    </span>
                  ) : null}
                </p>
                <p className="truncate text-xs font-medium text-[#8a6d1f]" title={cat.hint}>
                  {cat.hint}
                  {lastPull
                    ? ` · Last received ${new Date(lastPull).toLocaleString([], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}`
                    : ""}
                </p>
              </div>
              <div className="flex shrink-0 gap-4">
                <Switch
                  on={sw.pull}
                  disabled={!canEdit}
                  label={`${cat.label}: Live to Offline ${sw.pull ? "ON" : "OFF"}`}
                  onToggle={() => set(cat.id, "pull", !sw.pull)}
                />
                <Switch
                  on={sw.push}
                  disabled={!canEdit}
                  label={`${cat.label}: Offline to Live ${sw.push ? "ON" : "OFF"}`}
                  onToggle={() => set(cat.id, "push", !sw.push)}
                />
              </div>
            </div>
          );
        })}
      </div>
      <p className="px-1 text-xs font-medium text-[#8a6d1f]">
        Shop and branches always sync so data never mixes. Printer and
        this computer&apos;s device settings never sync. When the same
        record changes on both sides, the newer change wins and the
        older one is kept in the conflict log below.
      </p>
    </div>
  );
}

export interface SyncConflictView {
  category?: string | null;
  entity: string;
  entityId: string;
  winner: string;
  winnerAt?: string | null;
  loserAt?: string | null;
  createdAt?: string | null;
}

export function SyncConflictLog({ conflicts }: { conflicts?: SyncConflictView[] | null }) {
  if (!conflicts?.length) return null;
  return (
    <div className="rounded-2xl bg-[#f6f1e9] px-4 py-3 ring-1 ring-[#bfa06f]/50">
      <h3 className="text-sm font-black text-[#5d3a36]">Conflict log</h3>
      <p className="text-xs font-medium text-[#8a6d1f]">
        Changed on both sides — the newer change was kept.
      </p>
      <ul className="mt-2 space-y-1.5">
        {conflicts.slice(0, 5).map((c, i) => (
          <li key={`${c.entity}-${c.entityId}-${i}`} className="text-xs font-semibold text-[#6f5b3e]">
            {c.entity.replaceAll("_", " ")} — kept the {c.winner} change
            {c.createdAt
              ? ` · ${new Date(c.createdAt).toLocaleString([], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}`
              : ""}
          </li>
        ))}
      </ul>
    </div>
  );
}
