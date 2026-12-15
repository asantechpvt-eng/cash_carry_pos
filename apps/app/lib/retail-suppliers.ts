// Retail Suppliers directory — pure shaping (Xona full-parity,
// Nov 2026). No DB, no server imports, so
// lib/retail-suppliers.test.ts can cover it directly.
//
// DATA SOURCE (one master table, no fork): the `suppliers` table.
// The directory reads it through GET /api/retail/suppliers (the
// retail-scoped twin of GET /api/inventory/suppliers — the
// inventory route's write gate requires the "inventory" feature,
// which the business-type gate forces OFF for retail tenants, so
// retail cannot create through it; the read gate already carves
// retail out, and this route mirrors that carve-out with the
// retail_catalog key). Creating a supplier here inserts into the
// SAME table the GRN wizard and the supplier ledger read — one
// supplier store for the whole tenant, never a second.
//
// GRN free-text supplier names are NOT master rows: a GRN can
// carry a name with no supplier_id, and the supplier LEDGER shows
// those as `unlinked:<name>` rows (lib/retail-supplier-ledger-
// store.ts). The directory lists the master rows, and underneath
// it names the unlinked GRN-only names (from the ledger API) so
// they are visible and one click from becoming a real supplier.

/** One master-table supplier, as GET /api/retail/suppliers returns it. */
export interface RetailSupplierRow {
  id: string;
  name: string;
  contact_name: string | null;
  phone: string | null;
  whatsapp?: string | null;
  email: string | null;
  address: string | null;
  city?: string | null;
  ntn?: string | null;
  notes: string | null;
  is_active: boolean;
  created_at: string;
}

import { karachiDateOf } from "./retail-customers-page.ts";

/** Balance filter for the directory (owner Dec 7, 2026): only
 *  suppliers the shop still owes, or only settled ones. */
export type SupplierBalanceFilter = "all" | "payable" | "settled";

export interface SupplierDirectoryFilters {
  balance?: SupplierBalanceFilter;
  /** Payable per master supplier id, from the supplier ledger —
   *  the same map the directory table reads. */
  payableById?: ReadonlyMap<string, number>;
  /** Added-on range (Karachi dates of created_at, YYYY-MM-DD,
   *  inclusive). */
  from?: string;
  to?: string;
}
export interface SupplierLedgerDirectoryRow {
  id: string;
  name: string;
  /** False for GRN-only names with no master row. */
  is_linked: boolean;
  remaining_balance_paisa: number;
}

/**
 * The supplier names that appear ONLY on goods received notes
 * (ledger rows with is_linked false — the store keys them
 * `unlinked:<name>`) and have no master row. Sorted,
 * de-duplicated; a name that matches a master supplier
 * (case-insensitive) is NOT unlinked — it is that supplier, just
 * recorded by name on the GRN.
 */
export function unlinkedSupplierNames(
  ledgerRows: readonly SupplierLedgerDirectoryRow[],
  master: readonly RetailSupplierRow[],
): string[] {
  const masterNames = new Set(
    master.map((s) => s.name.trim().toLowerCase()),
  );
  const out = new Set<string>();
  for (const row of ledgerRows) {
    const unlinked = row.is_linked === false || row.id.startsWith("unlinked:");
    if (!unlinked) continue;
    const name = row.id.startsWith("unlinked:")
      ? row.id.slice("unlinked:".length).trim()
      : row.name.trim();
    if (!name) continue;
    if (masterNames.has(name.toLowerCase())) continue;
    out.add(name);
  }
  return [...out].sort((a, b) => a.localeCompare(b));
}

/** Filter master rows by name / contact / phone (substring,
 *  case-insensitive), optionally by payable balance and added-on
 *  date range (owner Dec 7, 2026: Nimbus-style filters on the
 *  Suppliers screen). balance "all" (or undefined) means every
 *  balance; from/to "" mean no date bound. */
export function filterSuppliers(
  rows: readonly RetailSupplierRow[],
  query: string,
  options?: SupplierDirectoryFilters,
): RetailSupplierRow[] {
  const q = query.trim().toLowerCase();
  const byQuery = !q
    ? [...rows]
    : rows.filter((r) =>
        [r.name, r.contact_name ?? "", r.phone ?? "", r.whatsapp ?? "", r.email ?? "", r.city ?? "", r.ntn ?? ""]
          .join(" ")
          .toLowerCase()
          .includes(q),
      );
  const balance = options?.balance ?? "all";
  const byBalance =
    balance === "all"
      ? byQuery
      : byQuery.filter((r) => {
          const payable = options?.payableById?.get(r.id) ?? 0;
          return balance === "payable" ? payable > 0 : payable === 0;
        });
  const from = (options?.from ?? "").trim();
  const to = (options?.to ?? "").trim();
  if (!from && !to) return byBalance;
  return byBalance.filter((r) => {
    const day = karachiDateOf(r.created_at);
    if (!day) return false;
    if (from && day < from) return false;
    if (to && day > to) return false;
    return true;
  });
}

export const MAX_SUPPLIER_NAME_LEN = 120;

/** Validate the add-supplier form (same fields as the inventory POST). */
export function parseSupplierCreate(
  body: unknown,
): {
  supplier: {
    name: string;
    contactName: string | null;
    phone: string | null;
    whatsapp: string | null;
    email: string | null;
    address: string | null;
    city: string | null;
    ntn: string | null;
    notes: string | null;
  };
} | { error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { error: "Send the supplier name and details." };
  }
  const b = body as Record<string, unknown>;
  const name = typeof b.name === "string" ? b.name.trim() : "";
  if (!name) return { error: "Supplier name is required." };
  if (name.length > MAX_SUPPLIER_NAME_LEN) {
    return { error: `Supplier name must be ${MAX_SUPPLIER_NAME_LEN} characters or less.` };
  }
  const pick = (
    key: string,
    max: number,
    label: string,
  ): { value: string | null } | { error: string } => {
    const raw = b[key];
    if (raw === undefined || raw === null) return { value: null };
    if (typeof raw !== "string") return { error: `${label} must be a text value.` };
    const value = raw.trim();
    if (value.length > max) {
      return { error: `${label} must be ${max} characters or less.` };
    }
    return { value: value === "" ? null : value };
  };
  const fields: Array<[string, number, string, string]> = [
    ["contactName", 120, "Contact name", "contactName"],
    ["phone", 40, "Phone", "phone"],
    ["whatsapp", 40, "WhatsApp", "whatsapp"],
    ["email", 160, "Email", "email"],
    ["address", 500, "Address", "address"],
    ["city", 80, "City", "city"],
    ["ntn", 40, "NTN", "ntn"],
    ["notes", 1000, "Notes", "notes"],
  ];
  const out: Record<string, string | null> = {};
  for (const [key, max, label] of fields) {
    const parsed = pick(key, max, label);
    if ("error" in parsed) return { error: parsed.error };
    out[key] = parsed.value;
  }
  return {
    supplier: {
      name,
      contactName: out.contactName,
      phone: out.phone,
      whatsapp: out.whatsapp,
      email: out.email,
      address: out.address,
      city: out.city,
      ntn: out.ntn,
      notes: out.notes,
    },
  };
}

/** (Dec 15 audit) Duplicate supplier guard: the same name + phone
 *  created twice splits the payable across two master records.
 *  Names compare trimmed/collapsed/lowercase; phones compare by
 *  digits with the Pakistan country code folded (0300…, +92 300…,
 *  300… are one number). */
export function normalizeSupplierName(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

export function normalizeSupplierPhone(
  phone: string | null | undefined,
): string {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("92")) {
    return `0${digits.slice(2)}`;
  }
  if (digits.length === 10 && digits.startsWith("3")) return `0${digits}`;
  return digits;
}

export function isDuplicateSupplier(
  a: { name: string; phone?: string | null; whatsapp?: string | null },
  b: { name: string; phone?: string | null; whatsapp?: string | null },
): boolean {
  return (
    normalizeSupplierName(a.name) === normalizeSupplierName(b.name) &&
    normalizeSupplierPhone(a.phone ?? a.whatsapp) ===
      normalizeSupplierPhone(b.phone ?? b.whatsapp)
  );
}

export const DUPLICATE_SUPPLIER_MESSAGE =
  "A supplier with this name and phone already exists — select the existing supplier instead of creating a duplicate.";
