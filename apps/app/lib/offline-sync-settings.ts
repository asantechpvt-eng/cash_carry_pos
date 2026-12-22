// Sync customization settings, live side (owner Dec 22, 2026):
// the live header Sync popup and the offline main computer show
// the same categories/directions/auto/interval. Settings live
// in offline_sync_settings (one row per tenant) and travel to
// the offline main on the next sync; settings changed offline
// travel up the same way. The newer change wins both ways.
// Category ids mirror offline/sync-categories.mjs — a parity
// test pins the two lists equal.

export const SYNC_CATEGORY_IDS = [
  "products", "stock", "customers", "suppliers", "sales",
  "purchases", "money", "users", "settings", "held",
] as const;

export interface SyncCategorySwitch {
  pull: boolean;
  push: boolean;
}

export interface OfflineSyncSettings {
  syncEnabled: boolean;
  autoSync: boolean;
  intervalMinutes: number;
  categories: Record<string, SyncCategorySwitch>;
  // Owner pressed Sync Now / Import All / Full Everything on
  // live; the offline main honours it once on its next sync.
  syncRequest: { mode: string; requestedAt: string } | null;
}

export const SYNC_INTERVALS = [1, 5, 10, 15, 30, 60, 120, 360, 720, 1440];

export function normalizeOfflineSyncSettings(
  raw: unknown,
): OfflineSyncSettings {
  const r =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const rawCats =
    r.categories && typeof r.categories === "object"
      ? (r.categories as Record<string, unknown>)
      : {};
  const categories: Record<string, SyncCategorySwitch> = {};
  for (const id of SYNC_CATEGORY_IDS) {
    const v = rawCats[id];
    const obj =
      v && typeof v === "object" ? (v as Record<string, unknown>) : null;
    categories[id] = {
      pull: obj ? obj.pull !== false : true,
      push: obj ? obj.push !== false : true,
    };
  }
  return {
    syncEnabled: r.syncEnabled !== false,
    autoSync: r.autoSync !== false,
    intervalMinutes: SYNC_INTERVALS.includes(Number(r.intervalMinutes))
      ? Number(r.intervalMinutes)
      : 5,
    categories,
    syncRequest: (() => {
      const req = r.syncRequest as Record<string, unknown> | null;
      if (!req || typeof req !== "object") return null;
      if (!["selected", "import-all", "full-everything"].includes(String(req.mode))) return null;
      const at = typeof req.requestedAt === "string" ? req.requestedAt : null;
      if (!at || !Number.isFinite(Date.parse(at))) return null;
      return { mode: String(req.mode), requestedAt: at };
    })(),
  };
}
