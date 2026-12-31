// Asan intent catalogue (registry) + parameter validation — the
// catalogue of things a user can ASK Asan about doing. This file
// is deliberately dependency-free (no imports) so it can be
// unit-tested under plain `node --test` and shared by the
// deterministic parser, the model fallback and the server intent
// layer without dragging the database layer along.
//
// GUIDE-ONLY since 19 Oct 2026 (owner reversed the Oct-15
// action-agent order): the registry no longer drives execution.
//   * Read-only actions (mutating: false) run immediately and
//     answer from canonical rows.
//   * MUTATING actions are recognised so the user gets step-by-step
//     GUIDANCE for the real screens (lib/ai/guidance.ts) — they
//     are never executed by Asan, there is no Confirm card and no
//     proposal token any more. pinRequired survives only as
//     inert metadata (always false since the PIN system was
//     removed on Dec 31, 2026).
//   * Roles are enforced server-side per action, identical to the
//     gates on the screens these actions mirror — a role that
//     cannot open the screen does not get its guidance either.
//   * An action with enabled: false is RECOGNISED (so the user gets
//     an honest "not available yet") but nothing further happens.
// Adding a topic = one registry row + one parser + one guidance
// entry.

export type OrderType = "dine_in" | "takeaway" | "delivery";

export interface ActionDef {
  id: string;
  /** Short label for cards and logs. */
  label: string;
  /** Roles allowed to use the action (server-enforced). */
  roles: readonly string[];
  /** Historical metadata: the PIN step no longer exists (PIN
   *  system removed Dec 31, 2026), so this is always false. Kept
   *  in the shape because brief consumers still read it. */
  pinRequired: boolean;
  /** True = changes data; requires proposal + explicit Confirm. */
  mutating: boolean;
  /** Platform feature key the underlying domain needs, if any. */
  feature: string | null;
  enabled: boolean;
  /** Plain-words reason shown when enabled is false. */
  unavailableNote?: { en: string; roman: string };
}

const MANAGERS = ["owner", "supervisor"] as const;
const ORDER_CREATORS = ["owner", "supervisor", "cashier"] as const;
const CUSTOMER_READERS = ["owner", "supervisor", "cashier", "waiter"] as const;

export const ACTION_REGISTRY: readonly ActionDef[] = [
  {
    id: "menu.set_price",
    label: "Change item price",
    roles: MANAGERS,
    pinRequired: false,
    mutating: true,
    feature: null,
    enabled: true,
  },
  {
    id: "menu.set_availability",
    label: "Item on/off",
    roles: MANAGERS,
    pinRequired: false,
    mutating: true,
    feature: null,
    enabled: true,
  },
  {
    id: "menu.add_item",
    label: "Add menu item",
    roles: MANAGERS,
    pinRequired: false,
    mutating: true,
    feature: null,
    enabled: true,
  },
  {
    id: "inventory.stock_in",
    label: "Stock entry",
    roles: MANAGERS,
    pinRequired: false,
    mutating: true,
    feature: "inventory",
    enabled: true,
  },
  {
    id: "orders.create_simple",
    label: "Create order",
    roles: ORDER_CREATORS,
    pinRequired: false,
    mutating: true,
    feature: null,
    enabled: true,
  },
  {
    id: "orders.list_today",
    label: "Today's orders",
    roles: ORDER_CREATORS,
    pinRequired: false,
    mutating: false,
    feature: null,
    enabled: true,
  },
  {
    id: "orders.status",
    label: "Order status",
    roles: ORDER_CREATORS,
    pinRequired: false,
    mutating: false,
    feature: null,
    enabled: true,
  },
  {
    id: "customers.lookup",
    label: "Customer lookup",
    roles: CUSTOMER_READERS,
    pinRequired: false,
    mutating: false,
    feature: "customers",
    enabled: true,
  },
  {
    id: "settings.storefront_toggle",
    label: "Online ordering on/off",
    roles: ["owner"],
    pinRequired: false, // Settings writes are owner-only, like the screen (PIN system removed Dec 31, 2026)
    mutating: true,
    feature: "online_store",
    enabled: true,
  },
  {
    id: "promotions.set_active",
    label: "Campaign on/off",
    roles: MANAGERS,
    pinRequired: false,
    mutating: true,
    // The Promotions module landed with Batch-1 (migration 026) —
    // the action executes against the real campaigns table and is
    // gated on the tenant's `promotions` feature, exactly like the
    // Promotions screen itself.
    feature: "promotions",
    enabled: true,
  },
];

export function getActionDef(id: string): ActionDef | null {
  return ACTION_REGISTRY.find((a) => a.id === id) ?? null;
}

export function actionAllowedForRole(def: ActionDef, role: string): boolean {
  return def.roles.includes(role);
}

// ---------------------------------------------------------------------
// Parse-level parameter shapes + validation. Parsers (deterministic
// or model) produce these "reference" params — item/customer names as
// typed — and the server resolves them to ids before any proposal.
// The same validators gate the model's JSON, so a hallucinated or
// malformed model parse dies here, never reaches an executor.
// ---------------------------------------------------------------------

export interface OrderLineRef {
  ref: string;
  qty: number;
  /** Variant name as typed, "base" for an explicit base-price pick,
   *  or null when the command did not name one. */
  variantRef: string | null;
}

export type ActionParams =
  | { itemRef: string; newPrice: number }
  | { itemRef: string; available: boolean }
  | {
      name: string;
      price: number;
      categoryRef: string | null;
      prepMinutes: number | null;
    }
  | {
      ingredientRef: string;
      qty: number;
      unit: string | null;
      unitCost: number | null;
    }
  | {
      type: OrderType | null;
      lines: OrderLineRef[];
      customerRef: string | null;
      deliveryAddress: string | null;
      deliveryFee: number | null;
    }
  | Record<string, never>
  | { orderNumber: number }
  | { query: string }
  | { enabled: boolean }
  | { campaignRef: string; active: boolean };

export type Validation =
  | { ok: true; params: ActionParams }
  | { ok: false; error: string };

const MAX_RUPEES = 1_000_000;

function str(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s.length > 0 && s.length <= max ? s : null;
}

function money(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  if (v <= 0 || v > MAX_RUPEES) return null;
  // Rupees with at most 2 decimals (paisa precision).
  return Math.round(v * 100) === v * 100 || Number.isInteger(v * 100)
    ? v
    : null;
}

function qtyVal(v: unknown, max: number): number | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  if (v <= 0 || v > max) return null;
  // Up to 3 decimals (the ledger's precision).
  return Math.round(v * 1000) / 1000 === v ? v : null;
}

export function validateParams(actionId: string, raw: unknown): Validation {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "params must be an object" };
  }
  const p = raw as Record<string, unknown>;
  switch (actionId) {
    case "menu.set_price": {
      const itemRef = str(p.itemRef, 120);
      const newPrice = money(p.newPrice);
      if (!itemRef) return { ok: false, error: "itemRef is required" };
      if (newPrice === null)
        return { ok: false, error: "newPrice must be a rupee amount > 0" };
      return { ok: true, params: { itemRef, newPrice } };
    }
    case "menu.set_availability": {
      const itemRef = str(p.itemRef, 120);
      if (!itemRef) return { ok: false, error: "itemRef is required" };
      if (typeof p.available !== "boolean")
        return { ok: false, error: "available must be a boolean" };
      return { ok: true, params: { itemRef, available: p.available } };
    }
    case "menu.add_item": {
      const name = str(p.name, 120);
      const price = money(p.price);
      if (!name) return { ok: false, error: "name is required" };
      if (price === null)
        return { ok: false, error: "price must be a rupee amount > 0" };
      let categoryRef: string | null = null;
      if (p.categoryRef !== undefined && p.categoryRef !== null) {
        categoryRef = str(p.categoryRef, 120);
        if (!categoryRef) return { ok: false, error: "categoryRef is invalid" };
      }
      let prepMinutes: number | null = null;
      if (p.prepMinutes !== undefined && p.prepMinutes !== null) {
        if (
          typeof p.prepMinutes !== "number" ||
          !Number.isInteger(p.prepMinutes) ||
          p.prepMinutes < 1 ||
          p.prepMinutes > 600
        ) {
          return { ok: false, error: "prepMinutes must be 1–600 or null" };
        }
        prepMinutes = p.prepMinutes;
      }
      return { ok: true, params: { name, price, categoryRef, prepMinutes } };
    }
    case "inventory.stock_in": {
      const ingredientRef = str(p.ingredientRef, 120);
      const qty = qtyVal(p.qty, 1_000_000);
      if (!ingredientRef) return { ok: false, error: "ingredientRef is required" };
      if (qty === null)
        return { ok: false, error: "qty must be a positive number (max 3 decimals)" };
      let unit: string | null = null;
      if (p.unit !== undefined && p.unit !== null) {
        unit = str(p.unit, 24);
        if (!unit) return { ok: false, error: "unit is invalid" };
      }
      let unitCost: number | null = null;
      if (p.unitCost !== undefined && p.unitCost !== null) {
        unitCost = money(p.unitCost);
        if (unitCost === null)
          return { ok: false, error: "unitCost must be a rupee amount > 0" };
      }
      return { ok: true, params: { ingredientRef, qty, unit, unitCost } };
    }
    case "orders.create_simple": {
      let type: OrderType | null = null;
      if (p.type !== undefined && p.type !== null) {
        if (p.type !== "dine_in" && p.type !== "takeaway" && p.type !== "delivery") {
          return { ok: false, error: "type must be dine_in, takeaway or delivery" };
        }
        type = p.type;
      }
      if (!Array.isArray(p.lines) || p.lines.length === 0 || p.lines.length > 20) {
        return { ok: false, error: "lines must be a non-empty array (max 20)" };
      }
      const lines: OrderLineRef[] = [];
      for (const rawLine of p.lines) {
        if (!rawLine || typeof rawLine !== "object") {
          return { ok: false, error: "each line must be an object" };
        }
        const l = rawLine as Record<string, unknown>;
        const ref = str(l.ref, 120);
        const qty = qtyVal(l.qty, 999);
        if (!ref) return { ok: false, error: "each line needs an item name" };
        if (qty === null || !Number.isInteger(qty))
          return { ok: false, error: "each line qty must be a whole number 1–999" };
        let variantRef: string | null = null;
        if (l.variantRef !== undefined && l.variantRef !== null) {
          variantRef = str(l.variantRef, 80);
          if (!variantRef) return { ok: false, error: "variantRef is invalid" };
        }
        lines.push({ ref, qty, variantRef });
      }
      let customerRef: string | null = null;
      if (p.customerRef !== undefined && p.customerRef !== null) {
        customerRef = str(p.customerRef, 160);
        if (!customerRef) return { ok: false, error: "customerRef is invalid" };
      }
      let deliveryAddress: string | null = null;
      if (p.deliveryAddress !== undefined && p.deliveryAddress !== null) {
        deliveryAddress = str(p.deliveryAddress, 1000);
        if (!deliveryAddress)
          return { ok: false, error: "deliveryAddress is invalid" };
      }
      let deliveryFee: number | null = null;
      if (p.deliveryFee !== undefined && p.deliveryFee !== null) {
        if (
          typeof p.deliveryFee !== "number" ||
          !Number.isFinite(p.deliveryFee) ||
          p.deliveryFee < 0 ||
          p.deliveryFee > MAX_RUPEES
        ) {
          return { ok: false, error: "deliveryFee must be a rupee amount ≥ 0" };
        }
        deliveryFee = p.deliveryFee;
      }
      return {
        ok: true,
        params: { type, lines, customerRef, deliveryAddress, deliveryFee },
      };
    }
    case "orders.list_today":
      return { ok: true, params: {} };
    case "orders.status": {
      if (
        typeof p.orderNumber !== "number" ||
        !Number.isInteger(p.orderNumber) ||
        p.orderNumber <= 0
      ) {
        return { ok: false, error: "orderNumber must be a positive integer" };
      }
      return { ok: true, params: { orderNumber: p.orderNumber } };
    }
    case "customers.lookup": {
      const query = str(p.query, 120);
      if (!query) return { ok: false, error: "query is required" };
      return { ok: true, params: { query } };
    }
    case "settings.storefront_toggle": {
      if (typeof p.enabled !== "boolean")
        return { ok: false, error: "enabled must be a boolean" };
      return { ok: true, params: { enabled: p.enabled } };
    }
    case "promotions.set_active": {
      const campaignRef = str(p.campaignRef, 120);
      if (!campaignRef) return { ok: false, error: "campaignRef is required" };
      if (typeof p.active !== "boolean")
        return { ok: false, error: "active must be a boolean" };
      return { ok: true, params: { campaignRef, active: p.active } };
    }
    default:
      return { ok: false, error: `unknown action "${actionId}"` };
  }
}
