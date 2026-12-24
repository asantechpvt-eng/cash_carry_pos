// Small client-side fetch helpers for the admin screens.
// (Owner Dec 23, 2026: Counter 2 par mouse load icon chal raha,
// gaib nahi ho raha.) A request to a hung main computer never
// settled, so every busy/loading state (and the Windows busy
// cursor) stayed forever. Every api() call now times out and
// throws, so callers' catch/finally reset their loading state.
export const API_GET_TIMEOUT_MS = 30_000;
export const API_WRITE_TIMEOUT_MS = 45_000;
/** Long operations (data reset / restore on a full catalog) run for
 *  minutes on the server inside one transaction. The standard 45 s
 *  write timeout made the page cry "server did not answer" while the
 *  server kept working and COMMITTED the reset (owner live,
 *  Dec 24, 2026 — he retried and the reset ran twice). Callers doing
 *  that kind of work pass this bound instead; the server side also
 *  refuses a duplicate reset, so a retry can never re-run it. */
export const API_LONG_TIMEOUT_MS = 15 * 60_000;
export const API_TIMEOUT_MESSAGE =
  "The server did not answer. Please try again.";

export type ApiInit = RequestInit & {
  /** Per-call timeout override (ms). Default: GET 30 s, write 45 s. */
  timeoutMs?: number;
};

export async function api<T = Record<string, unknown>>(
  path: string,
  init?: ApiInit,
): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  const timeoutMs =
    init?.timeoutMs ??
    (method === "GET" || method === "HEAD"
      ? API_GET_TIMEOUT_MS
      : API_WRITE_TIMEOUT_MS);
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const callerSignal = init?.signal;
  const onCallerAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener("abort", onCallerAbort, { once: true });
  }
  try {
    const res = await fetch(path, {
      ...init,
      signal: controller.signal,
      headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    });
    const data = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) {
      throw new Error(data.error ?? `Request failed (${res.status})`);
    }
    return data;
  } catch (e) {
    if (timedOut) {
      const err = new Error(API_TIMEOUT_MESSAGE);
      err.name = "TimeoutError";
      throw err;
    }
    throw e;
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener("abort", onCallerAbort);
  }
}

export const apiGet = <T = Record<string, unknown>>(path: string) => api<T>(path);

// ---- Offline-aware error text -------------------------------------------
// A fetch that never reaches the server rejects with a TypeError
// ("Failed to fetch" in Chrome, "Load failed" in Safari) — the raw
// browser string must never reach the screen. api() above surfaces
// HTTP failures as plain Errors carrying the server's own message, so
// a TypeError from an api() call always means the network itself
// failed. NOTE: the TypeError itself is rethrown untouched — the till
// branches on `instanceof TypeError` to queue sales offline.
export function isNetworkFailure(e: unknown): boolean {
  if (e instanceof TypeError) return true;
  if (e instanceof Error && e.name === "TimeoutError") return true;
  return typeof navigator !== "undefined" && !navigator.onLine;
}

/** Shown when an action cannot run because the device is offline. */
export const OFFLINE_ACTION_MESSAGE =
  "You’re offline — this needs the internet. Please reconnect and try again.";

/** Notice shown over already-loaded data when a refresh fails offline. */
export const OFFLINE_STALE_MESSAGE =
  "You’re offline — showing the last loaded data. It will refresh when the internet returns.";

/** Empty state shown when a screen has never loaded and the device is offline. */
export const OFFLINE_EMPTY_MESSAGE =
  "You’re offline — this screen needs the internet once to load. The till keeps working offline.";

/** The message to show for a caught error: the calm offline sentence
 *  for a network failure, the server's own message otherwise. */
export function errorText(e: unknown, fallback: string): string {
  if (isNetworkFailure(e)) return OFFLINE_ACTION_MESSAGE;
  return e instanceof Error ? e.message : fallback;
}
export const apiPost = <T = Record<string, unknown>>(path: string, body: unknown) =>
  api<T>(path, { method: "POST", body: JSON.stringify(body) });
/** POST for server work that legitimately takes minutes (data
 *  reset / restore). Same as apiPost but with the long timeout, so
 *  the page never reports failure while the server is still
 *  working — and still finishes the job. */
export const apiPostLong = <T = Record<string, unknown>>(
  path: string,
  body: unknown,
) =>
  api<T>(path, {
    method: "POST",
    body: JSON.stringify(body),
    timeoutMs: API_LONG_TIMEOUT_MS,
  });
export const apiPut = <T = Record<string, unknown>>(path: string, body: unknown) =>
  api<T>(path, { method: "PUT", body: JSON.stringify(body) });
// (172, Candela C4) PATCH for partial updates (GRN draft edits).
export const apiPatch = <T = Record<string, unknown>>(path: string, body: unknown) =>
  api<T>(path, { method: "PATCH", body: JSON.stringify(body) });
export const apiDelete = (path: string) => api(path, { method: "DELETE" });

// Multipart upload (e.g. item photos) — the browser sets the form
// content-type itself, so this bypasses the JSON helper above.
export async function apiUpload<T = Record<string, unknown>>(
  path: string,
  form: FormData,
): Promise<T> {
  const res = await fetch(path, { method: "POST", body: form });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error ?? `Upload failed (${res.status})`);
  }
  return data;
}

// Row shapes returned by the Phase 1 APIs (pg returns numeric as string).
export interface CategoryRow {
  id: string; parent_id: string | null; name: string; is_active: boolean; sort_order: number;
}
export interface VariantRow {
  id: string; name: string; price_paisa: number | null; price_delta_paisa: number; sort_order: number;
}
export interface ItemRow {
  id: string; category_id: string | null; name: string; name_ur: string | null;
  description: string | null;
  image_url: string | null;
  sku: string | null; price_paisa: number;
  /** Schema 032: per-item prep minutes for the till card chip; NULL = hidden. */
  prep_minutes: number | null;
  /** Schema 043 (desi pack): kitchen section + signature flag. The
   *  API only ever sends these to a desi_restaurant tenant whose
   *  desi keys are on — absent for every other tenant. */
  kitchen_section?: string | null;
  is_signature?: boolean;
  tax_profile_id: string | null;
  is_available: boolean; sort_order: number; variants: VariantRow[]; addon_group_ids: string[];
}
export interface AddonRow {
  id: string; name: string; price_paisa: number; is_active: boolean; sort_order: number;
}
export interface AddonGroupRow {
  id: string; name: string; min_select: number; max_select: number; sort_order: number; addons: AddonRow[];
}
export interface DealItemRow {
  id: string; item_id: string; item_name: string; qty: number; slot_label: string | null; sort_order: number;
}
export interface DealRow {
  id: string; name: string; description: string | null; price_paisa: number;
  /** 'YYYY-MM-DD' calendar dates (schema 019). */
  valid_from: string | null; valid_to: string | null;
  /** Schema 019 schedule/channel fields. Optional — snapshots cached
   *  by older tills predate them (absent = always valid, everywhere). */
  weekdays?: number | null;
  time_from?: string | null; time_to?: string | null;
  applies_to?: "all" | "till" | "storefront";
  schedule_state?: "always" | "active_now" | "scheduled" | "expired";
  is_active: boolean; sort_order: number; items: DealItemRow[];
}
/** A promotion campaign (schema 026), as the API serves it. The
 *  schedule fields follow the deals conventions (019); promo_code
 *  null = auto-apply, a code = coupon-style. */
export interface CampaignRow {
  id: string; name: string;
  kind: "percent" | "fixed";
  value_percent: number | null; value_paisa: number | null;
  target_type: "all" | "categories" | "items";
  target_ids: string[];
  badge_label: string | null;
  promo_code: string | null;
  valid_from: string | null; valid_to: string | null;
  weekdays: number | null;
  time_from: string | null; time_to: string | null;
  is_active: boolean;
  schedule_state?: "always" | "active_now" | "scheduled" | "expired";
  month_redemptions?: number;
  month_discount_paisa?: number;
  month_revenue_paisa?: number;
  created_at?: string; updated_at?: string;
}
export interface DiscountReasonRow {
  id: string; name: string; is_active: boolean; sort_order: number;
}
export interface DiscountRuleRow {
  id: string; name: string; discount_type: "percent" | "fixed";
  value_percent: string | null; value_paisa: number | null; min_bill_paisa: number;
  cap_paisa: number | null; requires_approval: boolean; reason_id: string | null;
  valid_from: string | null; valid_to: string | null; is_active: boolean;
}
export interface TaxProfileRow {
  id: string; name: string; rate_percent: string; is_default: boolean; is_active: boolean;
  /** Schema 014: prices on this profile already include the tax.
   *  Optional — snapshots cached by older tills predate the column. */
  prices_include_tax?: boolean;
}
export interface PaymentMethodRow {
  id: string; name: string; type: string; is_active: boolean; is_credit: boolean; sort_order: number;
  /** System tenders (052): the salary-deduction tender (confirm-only,
   *  never selectable in the pay modal) and the Owner Khata tender
   *  (owner + cashier only). Absent on older payloads. */
  is_staff_self?: boolean;
  is_owner_khata?: boolean;
}
export interface ServiceChargeRow {
  id: string; name: string; charge_type: "percent" | "fixed";
  value_percent: string | null; value_paisa: number | null; applies_to: string;
  is_active: boolean; sort_order: number;
}
/** Schema 028: a named delivery area with its own fee. */
export interface DeliveryZoneRow {
  id: string; name: string; fee_paisa: number;
  is_active: boolean; sort_order: number;
}
/** Schema 028: one row of GET /api/delivery/board — the day's delivery
 *  orders with their dispatch state (lib/delivery-board.ts). */
export interface DeliveryBoardOrderRow {
  id: string; order_number: number; branch_id: string;
  status: string; source: string;
  grand_total_paisa: number; delivery_fee_paisa: number;
  delivery_address: string | null;
  delivery_lat: number | null; delivery_lng: number | null;
  delivery_zone_id: string | null; zone_name: string | null;
  customer_name: string | null; customer_phone: string | null;
  rider_user_id: string | null; rider_name: string | null;
  assignment_status: string | null;
  board_status: "open" | "assigned" | "picked_up" | "delivered";
  cod_due_paisa: number;
  created_at: string; paid_at: string | null;
}
export interface DeliveryBoardBranchRow {
  id: string; name: string; address: string | null; is_active: boolean;
}
export interface BranchRow {
  id: string; name: string; code: string | null; address: string | null;
  phone: string | null; is_active: boolean; opening_hours: Record<string, unknown>;
}
export interface FloorRow {
  id: string; branch_id: string; name: string; is_active: boolean; sort_order: number;
}
export interface TableRow {
  id: string; branch_id: string; floor_id: string | null; name: string;
  seats: number; is_active: boolean; sort_order: number;
}
export interface TenantSettingsRow {
  currency_code: string; currency_symbol: string; rounding_rule: string;
  receipt_header: string | null; receipt_footer: string | null;
  receipt_show_tax_breakdown: boolean; receipt_show_qr: boolean;
  receipt_paper_width_mm: number; receipt_language: string;
  delivery_fee_paisa: number; rider_fee_paisa: number;
  kds_stale_minutes?: number;
  /** Schema 029: Home dashboard widget visibility
   *  (lib/home-widgets shape); null/absent = all blocks on. */
  home_widgets?: unknown;
  /** Invoice Studio (027): the customer receipt's paper + branding.
   *  Optional — settings payloads written before 027 lack them. */
  receipt_paper?: string;
  receipt_logo_url?: string | null;
  receipt_logo_width_px?: number;
  receipt_logo_align?: string;
  receipt_logo_border?: boolean;
  receipt_show_amount_words?: boolean;
  receipt_show_menu_qr?: boolean;
  receipt_show_token?: boolean;
  /** Schema 024: till order-panel layout (lib/till-panel shape). */
  till_panel_layout?: unknown;
  /** Schema 024: per-type prep estimates (lib/prep-estimates shape). */
  est_prep_by_type?: unknown;
  /** Schema 045: the tenant brand colour ("#rrggbb"); null/absent
   *  = no colour saved (the till falls back to its default orange,
   *  the dashboard to the standard look). Read by DesiTill and by
   *  AppShell's whole-dashboard theming (lib/brand-theme.ts) —
   *  desi_restaurant tenants only; other payloads omit the key. */
  brand_color?: string | null;
  /** Schema 200: the retail color scheme ({ light: {...}, dark:
   *  {...} } per lib/color-scheme.ts); null/absent = no custom
   *  scheme (the current Alkareem look). Read by AppShell, which
   *  applies it per mode over the brand-colour derivation. */
  color_scheme?: unknown;
  /** Schema 050: kitchen handling mode — 'kds' (default) or 'paper'
   *  (no kitchen screen; tickets auto-acknowledge). Absent on retail
   *  payloads and on snapshots written before 050. */
  kitchen_mode?: string;
  /** Schema 068: service charges and tax apply to dine-in orders
   *  only — every other order type prices both at 0. Absent/false =
   *  the pre-068 behaviour (charges and tax on every order type). */
  charges_dine_in_only?: boolean;
  /** Schema 082: the Desi till's order panel is sticky (pinned
   *  under the app header, its contents scrolling inside the
   *  panel). Default ON — an absent key (a payload written before
   *  082) resolves ON; only an explicit false renders the
   *  pre-sticky natural-height panel. Desi Restaurant Pack field:
   *  non-desi payloads omit the key. */
  desi_sticky_panel?: boolean;
  /** Schema 077: QZ Tray printer names as the cashier PC knows
   *  them — the kitchen printer (kitchen slips) and the cashier
   *  printer (bills/receipts + the kitchen slip's cashier copy).
   *  Null/absent = direct printing not configured; every print
   *  keeps the browser path. Absent on retail payloads. */
  kitchen_printer_name?: string | null;
  cashier_printer_name?: string | null;
}

/** Schema 024: orders.order_context — per-type detail fields. */
export interface OrderContextShape {
  vehicle_token?: string;
  vehicle_number?: string;
  pickup_note?: string;
  handled_by_user_id?: string;
  service_type?: string;
  waiter_user_id?: string;
}

// ---- Phase 2 (till) row shapes ---------------------------------------------
export interface TillSessionRow {
  id: string; branch_id: string; opened_by: string; status: string;
  opening_float_paisa: number; expected_paisa: number | null;
  blind_count_paisa: number | null; variance_paisa: number | null;
  opened_at: string; closed_at: string | null;
}
export interface SessionSummaryRow {
  paid_orders: number; open_orders: number; held_orders: number;
  voided_orders: number; gross_paisa: number; cash_paisa: number;
  refunds_paisa: number; refunds: number; expected_paisa: number;
  payments_by_method: { name: string; type: string; amount_paisa: number; payments: number }[];
}
export interface OrderAddonSnapshot {
  id: string | null; name: string; price_paisa: number; qty: number;
  deal_component?: boolean;
}
export interface OrderItemRow {
  id: string; item_id: string | null; deal_id: string | null;
  name_snapshot: string; variant_id: string | null;
  variant_name_snapshot: string | null; qty: number;
  unit_price_paisa: number; line_discount_paisa: number;
  line_total_paisa: number; tax_rate_percent: string; tax_paisa: number;
  addons: OrderAddonSnapshot[]; kot_round: number; is_voided: boolean;
}
export interface OrderPaymentRow {
  id: string; payment_method_id: string | null;
  method_name_snapshot: string; method_type_snapshot: string;
  amount_paisa: number; tendered_paisa: number; change_paisa: number;
}
export interface OrderRow {
  id: string; branch_id: string; till_session_id: string;
  order_number: number; trading_day: string; type: string;
  table_id: string | null; table_name?: string | null; status: string;
  subtotal_paisa: number; discount_total_paisa: number;
  service_total_paisa: number; tax_total_paisa: number;
  grand_total_paisa: number;
  service_breakdown: {
    name: string; amount_paisa: number;
    /** Schema 044: the rate a percent charge was priced at —
     *  present only on orders rung with a per-bill override. */
    rate_percent?: number;
  }[];
  /** Schema 044 (Desi till): per-bill percent overrides recorded
   *  on the order (null = tenant defaults ruled). pg numeric —
   *  arrives as a string over the wire. */
  service_percent_override?: string | number | null;
  tax_percent_override?: string | number | null;
  tax_breakdown: {
    rate_percent: number; taxable_paisa: number; tax_paisa: number;
    /** Schema 014: part of tax_paisa extracted from tax-inclusive
     *  prices (absent on orders stored before the feature). */
    included_paisa?: number;
  }[];
  discount_rule_id: string | null; discount_reason_id: string | null;
  discount_name: string | null; discount_approved_by: string | null;
  /** Schema 011: where the order-level discount came from
   *  ('rule' | 'manual' | 'loyalty' | 'coupon' | 'campaign').
   *  Detail payloads carry it (SELECT *); list summaries may not. */
  discount_source?: string | null;
  created_by: string; paid_at: string | null; created_at: string;
  /** fetchOrderDetail resolves the creator's name (additive) so
   *  detail views can say who rang the order without a second call. */
  created_by_name?: string | null;
  source?: string; online_status?: string;
  online_reject_reason?: string | null; online_note?: string | null;
  customer_id?: string | null; rider_user_id?: string | null;
  /** Till order-LIST summaries only (additive): the attached
   *  customer's name and the bill's total item quantity, resolved
   *  by the list query so the till's strips and the Desi Saved
   *  Orders list can label a row without a detail fetch. Absent on
   *  detail payloads and older responses. */
  customer_name?: string | null;
  items_count?: number;
  /** Till order-LIST summaries only (additive): the tender(s) that
   *  paid the order, snapshot names joined "Cash + Card" for a
   *  split; null on unpaid orders. The Desi till's Recent Orders
   *  strip labels its paid rows with it; other consumers ignore it. */
  tender_label?: string | null;
  /** Staff self orders (052): the staff member's identity, stamped
   *  server-side at creation; self_status none|pending|confirmed|
   *  rejected. Absent on payloads from before 052. */
  staff_self_by?: string | null;
  staff_self_name?: string | null;
  self_status?: string | null;
  self_decided_by?: string | null;
  self_decided_at?: string | null;
  self_reject_reason?: string | null;
  fbr_invoice_no?: string | null; fbr_status?: string | null;
  fbr_qr_payload?: string | null; fbr_error?: string | null;
  bill_requested?: boolean; bill_requested_at?: string | null;
  delivery_fee_paisa?: number; delivery_address?: string | null;
  /** Schema 022: storefront drop pin (null on till/waiter orders). */
  delivery_lat?: number | null; delivery_lng?: number | null;
  /** Schema 028: the till-picked delivery zone (null elsewhere). */
  delivery_zone_id?: string | null;
  /** Schema 024: dine-in / service head-count + per-type details. */
  guests?: number | null;
  order_context?: OrderContextShape | null;
  handled_by_name?: string | null;
  context_waiter_name?: string | null;
  /** Waiter attribution (owner order, Oct 24 2026): the picked
   *  waiter, else the creator when the creator is a waiter
   *  (lib/waiter-logic pickWaiterName) — the name every slip and
   *  every recent/pending row shows for a waiter-originated
   *  order. Null = no waiter attribution, and then no waiter
   *  line renders anywhere. */
  waiter_name?: string | null;
  /** The order creator's role when a payload carries it (the board
   *  read does — see BoardOrderRow; the creator's name is declared
   *  above, where the detail fetch resolves it). */
  created_by_role?: string | null;
  delivery_assignment?: DeliveryAssignmentRow | null;
  customer?: { id: string; name: string; phone: string; address?: string | null; is_owner_khata?: boolean } | null;
  tickets?: KotTicketRow[];
  kitchen?: { state: string; acknowledged: boolean };
  items: OrderItemRow[]; payments: OrderPaymentRow[];
  voids: Record<string, unknown>[];
}
export interface ReceiptData {
  tenant_name: string; branch_name: string;
  /** (193, retail slip) True when tenant_name is the slip's own
   *  shop-name setting — the retail slip prints it small. Absent =
   *  the Business Name at today's size. */
  tenant_name_small?: boolean;
  branch_address: string | null; branch_phone: string | null;
  header: string | null; footer: string | null;
  currency_symbol: string; paper_width_mm: number;
  receipt_language: string;
  show_tax_breakdown: boolean;
  /** Invoice Studio (027), additive: the customer paper choice, the
   *  branding block and the opt-in receipt extras. Absent on payloads
   *  from before 027 — every element renders only when present AND
   *  enabled, so a default receipt is byte-for-byte the old one. */
  paper?: string;
  logo?: {
    url: string; width_px: number; align: string; border: boolean;
  } | null;
  amount_words?: string | null;
  show_token?: boolean;
  token_no?: number | null;
  menu_qr_svg?: string | null;
  order_number: number;
  /** Offline-queued sales only: the words the receipt prints in
   *  place of an order number (the server assigns the real number
   *  at sync). Absent on every server payload — renders exactly as
   *  before. */
  order_label?: string | null;
  trading_day: string; type: string;
  table_name: string | null; status: string; status_label: string;
  cashier_name: string | null; created_at: string; paid_at: string | null;
  /** Print slips pack: the order creator's name when they hold the
   *  waiter role (waiter orders are created_by the waiter). Only the
   *  pre-bill renders it; the receipt itself ignores this field. */
  waiter_name?: string | null;
  lines: {
    name: string; name_ur: string | null; variant: string | null; addons: OrderAddonSnapshot[];
    qty: number; unit_price_paisa: number; line_discount_paisa: number;
    line_total_paisa: number; tax_rate_percent: string; tax_paisa: number;
    kot_round: number;
  }[];
  subtotal_paisa: number;
  discount: { name: string | null; reason: string | null; amount_paisa: number } | null;
  /** (Dec 9, retail slip) YOU HAVE SAVED: money discount + free
   *  unit value. Absent = the discount figure alone. */
  saved_paisa?: number;
  service_charges: {
    name: string; amount_paisa: number;
    /** Schema 044: present only when the order was rung with a
     *  per-bill service percent override — the applied rate. */
    rate_percent?: number;
  }[];
  /** Schema 044: the per-bill overrides recorded on the order
   *  (null/absent = tenant defaults) — the receipt labels the
   *  applied percent from the stored order, so a reprint matches
   *  the original bill exactly. */
  service_percent_override?: number | null;
  tax_percent_override?: number | null;
  tax_breakdown: {
    rate_percent: number; taxable_paisa: number; tax_paisa: number;
    included_paisa?: number;
  }[] | null;
  tax_total_paisa: number; grand_total_paisa: number;
  /** Delivery orders (Phase 6): the fee as stored on the order, the
   *  snapshotted address and the customer — the rider works from this
   *  printout. Absent/null on pre-delivery payloads. */
  delivery_fee_paisa?: number;
  delivery_address?: string | null;
  customer?: { name: string; phone: string } | null;
  /** Staff self orders (052): the staff member whose order this is
   *  and its decision state. Renders as a "Self order — [Name]" line
   *  so a reprint carries the record the owner deducts against. */
  staff_self_name?: string | null;
  self_status?: string | null;
  payments: { method: string; type: string; amount_paisa: number; tendered_paisa: number; change_paisa: number }[];
  change_paisa: number;
  fbr: { invoice_no: string; status: string; qr_svg: string; payload: string } | null;
  /** (173, Candela C5) Retail receipt extras — all optional, so
   *  older payloads render exactly as before. The QZ receipt
   *  prints the salesperson + note (which it never did), the
   *  adjustment row, the additional comments, a DUPLICATE marker
   *  for reprints, and the RETURN slip (negative lines + refund
   *  split). `copies` is how many times the direct path prints
   *  the receipt (1–5); the browser fallback prints once. */
  salesperson_name?: string | null;
  note?: string | null;
  additional_note?: string | null;
  adjustment?: { amount_paisa: number; note: string | null } | null;
  receipt_type?: "primary" | "duplicate";
  copies?: number;
  is_return?: boolean;
  return_no?: string | null;
  return_reason?: string | null;
  original_bill_ref?: string | null;
  refund_paisa?: number;
  credit_reversed_paisa?: number;
  /** (189, Candela completion T6) Mixed bill: the value of the
   *  returns riding this sale (printed as a "Returns" row before
   *  the TOTAL, with the credit_reversed_paisa above as a plus
   *  row) and the cash handed back when the returns outweighed
   *  the sale. Absent/0 on every plain receipt. */
  returns_paisa?: number;
  cash_refund_paisa?: number;
  /** (Dec 2, 2026 — retail slip design) Retail-only slip fields,
   *  all optional so restaurant payloads render exactly as
   *  before: the credit sale's khata balance after this bill
   *  (printed as Outstanding Balance on the retail slip), the
   *  offline-queued marker, and the void marker. Only the retail
   *  slip builder (lib/retail-slip-html.ts) reads them. */
  credit_outstanding_paisa?: number | null;
  offline_queued?: boolean;
  is_void?: boolean;
}

// --- Phase 3: KDS, boards, customers --------------------------------------
export interface KitchenStationRow {
  id: string; branch_id: string; name: string; is_default: boolean;
  is_active: boolean; sort_order: number;
}
export interface KotTicketItemRow {
  order_item_id: string; qty: number; name_snapshot: string;
  variant_name_snapshot: string | null;
  addons: OrderAddonSnapshot[]; kot_round: number;
  /** Slip prices (owner decision, Oct 23, 2026): the order line's
   *  stored unit-price snapshot, carried on the ticket payload so
   *  the kitchen slip's copies can print line amounts without a
   *  second read. Optional — shapes assembled away from lib/kot's
   *  queries may lack it; slipTicketsForOrder then falls back to
   *  the order detail's own lines, and a line with no known price
   *  prints no amount (never a guessed number). */
  unit_price_paisa?: number;
  /** Schema 043 (desi pack): the menu item's kitchen section. Only
   *  present when the tenant is desi + desi_kitchen_sections is on;
   *  null then means unset (reads as General). Absent otherwise. */
  kitchen_section?: string | null;
}
export interface KotTicketRow {
  id: string; branch_id: string; order_id: string; station_id: string;
  station_name: string; kot_round: number; status: string;
  acknowledged_by: string | null; acknowledged_at: string | null;
  /** Schema 050: 'user' | 'paper_mode' | null (pre-050 rows / tickets
   *  not yet acknowledged). Absent on payloads written before 050. */
  acknowledged_via?: string | null;
  ready_at: string | null; served_at: string | null; created_at: string;
  order_number: number; order_type: string; order_status: string;
  /** Invoice Studio (027): the order's counter-pickup token (null on
   *  orders created before the migration). */
  token_no?: number | null;
  delivery_address: string | null;
  guests?: number | null;
  order_context?: OrderContextShape | null;
  table_name: string | null; age_seconds: number; stale: boolean;
  stale_minutes: number | null;
  /** Waiter attribution (owner order, Oct 24 2026): picked waiter
   *  first, else the creator when the creator is a waiter —
   *  rendered on the ticket card AND on the ticket's kitchen slip.
   *  Null = no line. */
  waiter_name?: string | null;
  items: KotTicketItemRow[];
}
export interface CustomerRow {
  id: string; name: string; phone: string; phone_normalized: string; phone2: string | null;
  email: string | null; address: string | null; notes: string | null;
  /** Schema 033: optional, "yyyy-mm-dd" when set. */
  date_of_birth: string | null;
  merged_into_id: string | null; is_active: boolean;
  total_orders: number; total_spent_paisa: number;
  khata_balance_paisa: number;
  /** Schema 052: true on the reserved Owner (Personal Khata)
   *  account row. Optional — older cached payloads predate it. */
  is_owner_khata?: boolean;
  /** Phase 10 (M15): live loyalty points balance (ledger chain sum). */
  loyalty_points: number;
  /** Mandatory-customer build: PAID-order visit count + most recent
   *  paid visit (canonical stats, lib/customers CUSTOMER_COLUMNS). */
  paid_visits: number;
  last_visit_at: string | null;
  created_at: string; updated_at: string;
}
/** Canonical per-customer stats from GET /api/customers/[id].stats —
 *  visits = PAID orders, spent = SUM over paid, plus top items. */
export interface CustomerStats {
  visits: number;
  totalSpentPaisa: number;
  lastVisitAt: string | null;
  topItems: { name: string; qty: number; orders: number }[];
}
/** Reservations (schema 025) — one booking in the canonical read
 *  shape (lib/reservations RESERVATION_COLUMNS). guest_name /
 *  guest_phone are the booking-time snapshots; customer_name is the
 *  live customer record's name when one is attached. */
export interface ReservationRow {
  id: string; branch_id: string; branch_name: string;
  customer_id: string | null; customer_name: string | null;
  guest_name: string; guest_phone: string | null;
  table_id: string | null; table_name: string | null;
  reserved_for: string; guests: number; status: string; notes: string | null;
  created_by: string; seated_order_id: string | null; seated_order_number: number | null;
  created_at: string; updated_at: string;
}
export interface BoardTicketRow {
  id: string; station_id: string; station_name: string; kot_round: number;
  status: string; acknowledged_at: string | null; created_at: string;
}
export interface BoardOrderRow {
  id: string; branch_id: string; order_number: number; trading_day: string;
  /** Invoice Studio (027): counter-pickup token, when the order has one. */
  token_no?: number | null;
  type: string; status: string;
  source?: string; online_status?: string;
  online_reject_reason?: string | null; online_note?: string | null;
  /** Staff self orders (052): whose self order this is + its state. */
  staff_self_by?: string | null;
  staff_self_name?: string | null;
  self_status?: string | null;
  subtotal_paisa: number; discount_total_paisa: number;
  service_total_paisa: number; tax_total_paisa: number; grand_total_paisa: number;
  discount_name: string | null; table_id: string | null; table_name: string | null;
  customer_id: string | null; customer_name: string | null; customer_phone: string | null;
  rider_user_id: string | null; rider_name: string | null;
  bill_requested?: boolean; bill_requested_at?: string | null;
  delivery_fee_paisa?: number; delivery_address?: string | null;
  delivery_lat?: number | null; delivery_lng?: number | null;
  /** Schema 024: head-count + per-type details (+ resolved names). */
  guests?: number | null;
  order_context?: OrderContextShape | null;
  handled_by_name?: string | null;
  context_waiter_name?: string | null;
  /** Waiter attribution (owner order, Oct 24 2026): picked waiter
   *  first, else the creator when the creator is a waiter
   *  (lib/waiter-logic pickWaiterName) — the board/history row's
   *  Waiter line. Null = no waiter attribution, no line. */
  waiter_name?: string | null;
  /** The order's creator (orders.created_by) with their role — the
   *  cashier's Waiter Orders tab groups unpaid orders whose creator
   *  holds the waiter role; the name is that waiter's attribution. */
  created_by?: string | null;
  created_by_name?: string | null;
  created_by_role?: string | null;
  /** Orders → History only (additive): the at-a-glance items
   *  summary composed server-side from the order's first lines —
   *  "Chicken Karahi ×1, Naan ×4 +2 more", names whole. Absent on
   *  board payloads; empty string when the order has no live lines. */
  items_summary?: string | null;
  delivery?: {
    assignment_id: string; rider_user_id: string; status: string;
    assigned_at: string; picked_up_at: string | null; delivered_at: string | null;
  } | null;
  synced_from_offline?: boolean; price_variance_paisa?: number;
  fbr_invoice_no?: string | null; fbr_status?: string | null; fbr_error?: string | null;
  paid_at: string | null; created_at: string;
  kitchen: { state: string; acknowledged: boolean; tickets: BoardTicketRow[] };
}
export interface RiderRow {
  id: string; full_name: string; phone: string | null; branch_id: string | null;
}

// ---- Phase 6 (waiter + delivery) row shapes --------------------------------
export interface DeliveryAssignmentRow {
  id: string; order_id: string; rider_user_id: string; rider_name?: string;
  assigned_by: string; status: string;
  assigned_at: string; picked_up_at: string | null;
  delivered_at: string | null; returned_at: string | null;
}
export interface WaiterTableOrder {
  id: string; order_number: number; grand_total_paisa: number;
  bill_requested: boolean; status: string; line_count: number; created_at: string;
}
export interface WaiterTable {
  id: string; name: string; seats: number;
  state: "free" | "occupied"; orders: WaiterTableOrder[];
}
export interface WaiterFloor {
  id: string | null; name: string; tables: WaiterTable[];
}
export interface RiderOrderRow {
  assignment_id: string; assignment_status: string;
  assigned_at: string; picked_up_at: string | null; delivered_at: string | null;
  order_id: string; order_number: number; branch_id: string;
  order_status: string; grand_total_paisa: number;
  delivery_address: string | null; delivery_fee_paisa: number;
  delivery_lat: number | null; delivery_lng: number | null;
  trading_day: string; created_at: string;
  customer_name: string | null; customer_phone: string | null;
  line_count: number; cod_due_paisa: number;
}
export interface RiderDayFiguresRow {
  delivered_count: number; cod_cash_paisa: number;
  fees_earned_paisa: number; net_payable_paisa: number; rider_fee_paisa: number;
}
export interface RiderSettlementRow {
  id: string; branch_id: string; rider_user_id: string; rider_name?: string;
  trading_day: string; delivered_count: number; cod_cash_paisa: number;
  fees_earned_paisa: number; net_payable_paisa: number; rider_fee_paisa: number;
  status: string; settled_by: string; settled_by_name?: string; settled_at: string;
}

// Row shapes returned by the Phase 4 report APIs (lib/reports.ts).
export interface ReportSessionRow {
  id: string; branch_id: string; branch_name: string | null;
  cashier_id: string; cashier_name: string | null;
  status: string; opened_at: string; closed_at: string | null;
  opening_float_paisa: number; expected_paisa: number | null;
  blind_count_paisa: number | null; variance_paisa: number | null;
  orders_count: number;
}
export interface ZReportRow {
  session: {
    id: string; branch_id: string; branch_name: string | null;
    cashier_id: string; cashier_name: string | null;
    status: string; opened_at: string; closed_at: string | null;
    opening_float_paisa: number; expected_paisa: number | null;
    blind_count_paisa: number | null; variance_paisa: number | null;
  };
  figures: {
    orders_paid: number; orders_open: number; orders_held: number; orders_voided: number;
    subtotal_paisa: number; discount_paisa: number; service_paisa: number;
    tax_paisa: number; gross_paisa: number;
    refunds_paisa: number; refunds_count: number; voids_count: number;
    cash_paisa: number;
    payments_by_method: { name: string; type: string; amount_paisa: number; payments: number }[];
    service_breakdown: { name: string; amount_paisa: number }[];
    tax_breakdown: { name: string | null; label: string; rate_percent: number; taxable_paisa: number; tax_paisa: number }[];
  };
}
export interface DailyFiguresRow {
  orders: number; subtotal_paisa: number; discount_paisa: number;
  service_paisa: number; tax_paisa: number; gross_paisa: number;
  refunds_paisa: number; refunds_count: number; net_paisa: number; avg_bill_paisa: number;
}
export interface DailySalesRow {
  days: {
    trading_day: string;
    totals: DailyFiguresRow;
    offline?: { orders: number; variance_paisa: number };
    branches: { branch_id: string; branch_name: string; figures: DailyFiguresRow }[];
  }[];
  /** Schema 024: paid sales per order type (all five, zeros included). */
  byType?: { type: string; orders: number; gross_paisa: number }[];
}
export interface PaymentModesRow {
  modes: {
    name: string; type: string; payments: number; amount_paisa: number;
    share_percent: number; refunds_paisa: number;
  }[];
  total_paisa: number;
  refunds_total_paisa: number;
}
/** Per-order report (Reports → Orders): one row per order in scope —
 *  every status — plus scope totals that reconcile with Daily Sales
 *  (paid_gross_paisa) and Payment Modes (by_method) by construction. */
export interface OrdersReportRow {
  orders: {
    id: string; order_number: number; created_at: string;
    trading_day: string; type: string; status: string;
    table_name: string | null; customer_name: string | null;
    items_count: number; grand_total_paisa: number;
    payment_methods: string | null; created_by_name: string | null;
  }[];
  page: number;
  page_size: number;
  total_count: number;
  totals: {
    orders: number;
    by_status: { status: string; orders: number; total_paisa: number }[];
    paid_orders: number;
    paid_gross_paisa: number;
    by_method: { name: string; type: string; payments: number; amount_paisa: number }[];
    payments_total_paisa: number;
  };
}
export interface ItemsSoldRow {
  items: {
    item_id: string | null; deal_id: string | null; name: string;
    variant_name: string | null; identity: string; category: string;
    qty: number; gross_paisa: number; line_discount_paisa: number;
    net_paisa: number; share_percent: number;
  }[];
  categories: { category: string; qty: number; gross_paisa: number }[];
  total_qty: number;
  total_gross_paisa: number;
}
export interface CashiersRow {
  cashiers: {
    user_id: string; name: string; sessions: number; orders: number;
    gross_paisa: number; avg_bill_paisa: number; refunds_count: number;
  }[];
}

// ---- Phase 8 (M11 full reports + M12 storefront) row shapes ---------------
export interface HourlySalesReportRow {
  days: {
    trading_day: string;
    hours: { hour: number; orders: number; gross_paisa: number; is_peak: boolean }[];
    totals: { orders: number; gross_paisa: number };
  }[];
  totals: { orders: number; gross_paisa: number };
}
export interface CategorySalesReportRow {
  categories: {
    category_id: string; category: string; parent_id: string | null;
    parent_name: string | null; depth: number;
    own_qty: number; own_gross_paisa: number;
    qty: number; gross_paisa: number; share_percent: number;
  }[];
  deals: { qty: number; gross_paisa: number; share_percent: number };
  uncategorized: { qty: number; gross_paisa: number; share_percent: number };
  total_qty: number; total_gross_paisa: number;
}
export interface DiscountReportRow {
  rows: {
    kind: "rule" | "manual" | "line" | "coupon" | "loyalty" | "campaign"; rule_id: string | null;
    coupon_id: string | null; name: string;
    orders: number; subtotal_paisa: number; discount_paisa: number;
    percent_of_subtotal: number; approved_orders: number;
    approvers: { user_id: string; name: string | null; orders: number; discount_paisa: number }[];
  }[];
  coupons: { coupon_id: string; code: string; redemptions: number; discount_paisa: number }[];
  totals: { orders: number; subtotal_paisa: number; discount_paisa: number; percent_of_subtotal: number };
}
export interface LoyaltyLiabilityRow {
  outstanding_points: number; value_paisa: number;
  customers_with_points: number; enabled: boolean; point_value_paisa: number;
}
export interface TaxCollectedReportRow {
  groups: {
    rate_percent: number; name: string | null; label: string;
    taxable_paisa: number; tax_paisa: number;
  }[];
  total_taxable_paisa: number; total_tax_paisa: number;
}
export interface VoidsAuditReportRow {
  rows: {
    id: string; kind: "void" | "refund"; order_id: string; order_number: number;
    branch_id: string; branch_name: string | null; order_status: string;
    amount_paisa: number; reason_name: string | null; reason_text: string | null;
    cashier_id: string; cashier_name: string | null;
    approver_id: string | null; approver_name: string | null; created_at: string;
  }[];
  totals: { voids: number; voids_paisa: number; refunds: number; refunds_paisa: number };
  truncated: boolean;
}
export interface TheftRadarReportRow {
  thresholds: {
    discount_percent: number; void_count: number;
    single_amount_paisa: number; session_variance_paisa: number;
  };
  staff: {
    user_id: string; name: string | null;
    bills: number; gross_paisa: number;
    discounts_count: number; discounts_paisa: number;
    discount_percent: number | null;
    voids_count: number; voids_paisa: number;
    refunds_count: number; refunds_paisa: number;
    largest_single_paisa: number;
    sessions_closed: number; variance_total_paisa: number;
    largest_variance_paisa: number;
    flags: { rule: string; label: string; value: number; limit: number }[];
  }[];
  events: {
    id: string; kind: "void" | "refund" | "discount" | "session_variance";
    at: string; staff_id: string; staff_name: string | null;
    order_id: string | null; order_number: number | null;
    amount_paisa: number; detail: string | null; breached: string[];
  }[];
  attention_count: number;
  truncated: boolean;
  viewer_role: string | null;
}
export interface KitchenPerformanceReportRow {
  stations: {
    station_id: string; station_name: string; branch_id: string;
    branch_name: string | null; tickets: number; acknowledged: number;
    ready: number; cancelled: number;
    avg_ack_seconds: number | null; avg_ready_seconds: number | null; stale: number;
  }[];
  totals: {
    tickets: number; avg_ack_seconds: number | null;
    avg_ready_seconds: number | null; stale: number;
  };
  stale_minutes: number;
}
export interface CustomerReportRow {
  top: {
    customer_id: string; name: string; phone: string; orders: number;
    total_spent_paisa: number; first_order_at: string; last_order_at: string;
  }[];
  summary: {
    customers_in_period: number; new_customers: number;
    returning_customers: number; repeat_customers: number;
    orders_with_customer: number; walk_in_orders: number;
  };
}
export interface StorefrontSettingsRow {
  tenant_id: string; branch_id: string | null;
  enabled: boolean; accepting_orders: boolean;
  headline: string | null; welcome_text: string | null;
  announcement: string | null; banner_color: string; min_order_paisa: number;
}

/* ---- Inventory (Phase 7, M10) ---- */

/** One repeatable custom detail row ({ label, value }) — the tenant's
 *  own fields on an ingredient or a recipe (054). */
export interface CustomDetail {
  label: string;
  value: string;
}

export interface IngredientRow {
  id: string;
  name: string;
  /** Optional Urdu name (079, gap G13); null = English only,
   *  exactly as before. Staff-facing surfaces show it under the
   *  English name when present. */
  name_ur: string | null;
  unit: "g" | "kg" | "ml" | "l" | "pcs";
  base_unit: "g" | "ml" | "pcs";
  /** The rounded shadow rate (round(milli / 1000)) — display
   *  fallback only; cost_rate_milli_paisa is the truth. */
  cost_per_unit_paisa: number;
  /** The exact standing rate: milli-paisa per base unit (070).
   *  Rs 495/kg = 49,500 — every cost derives from this. */
  cost_rate_milli_paisa: number;
  reorder_level: number;
  is_active: boolean;
  sort_order: number;
  /** Tenant-defined category (054); null = uncategorised. */
  category: string | null;
  /** The pack the owner buys in (054) + how many base units one pack
   *  holds. Both null = no purchase unit. Stock is always kept in base
   *  units; this only helps the purchase form convert packs → base. */
  purchase_unit_label: string | null;
  purchase_unit_qty: number | null;
  custom_details: CustomDetail[];
  /** Home inventory section (069, desi pack); null = no section. */
  section_id: string | null;
  /** Usual vendor — the suppliers table (017/069); null = none. */
  supplier_id: string | null;
}

export interface StockLevelRow {
  ingredient_id: string;
  name: string;
  unit: string;
  base_unit: "g" | "ml" | "pcs";
  cost_per_unit_paisa: number;
  /** The exact standing rate, milli-paisa per base unit (070) —
   *  stock_value_paisa is computed from it server-side. */
  cost_rate_milli_paisa: number;
  reorder_level: number;
  // No is_active here on purpose: the stock endpoint only ever returns
  // ACTIVE ingredients (fetchStockLevels filters them), so the field
  // does not exist in the payload. (A phantom is_active in this type
  // once made the UI tag every row "(inactive)".)
  stock_qty: number;
  stock_value_paisa: number;
  low_stock: boolean;
}

export interface LowStockRow {
  branch_id: string;
  branch_name: string;
  ingredient_id: string;
  name: string;
  unit: string;
  base_unit: "g" | "ml" | "pcs";
  reorder_level: number;
  stock_qty: number;
  /** Train 43 (G16): days-of-stock forecast (on-hand ÷ last-7-days'
   *  average daily use); null = no use in the last 7 days. */
  days_of_stock?: number | null;
  usage_last_7d_qty?: number;
}

export interface MovementRow {
  id: string;
  branch_id: string;
  branch_name: string;
  ingredient_id: string;
  ingredient_name: string;
  ingredient_unit: string;
  kind: string;
  qty_delta: number;
  unit_cost_paisa: number;
  value_paisa: number;
  order_id: string | null;
  order_number: number | null;
  order_void_id: string | null;
  stock_count_id: string | null;
  note: string | null;
  created_by: string;
  actor_name: string | null;
  created_at: string;
}

export interface RecipeLineRow {
  id?: string;
  /** "ingredient" deducts stock on sale; "other" (054) is a free-text
   *  component that counts into cost only and never deducts stock. */
  kind: "ingredient" | "other";
  ingredient_id: string | null;
  ingredient_name?: string;
  unit?: string;
  /** The ingredient's standing cost per base unit (ingredient
   *  lines) — since 070 the rounded shadow of the exact rate. */
  cost_per_unit_paisa?: number | null;
  /** The ingredient's exact standing rate in milli-paisa per base
   *  unit (ingredient lines, 070) — the cost truth when present. */
  cost_rate_milli_paisa?: number | null;
  qty_per_unit: number;
  /** "Other" lines only: the typed name, unit and per-unit cost. */
  custom_name?: string | null;
  custom_unit?: string | null;
  custom_cost_paisa?: number | null;
}

export interface RecipeRow {
  id: string;
  menu_item_id: string;
  item_name: string;
  variant_id: string | null;
  variant_name: string | null;
  custom_details: CustomDetail[];
  lines: RecipeLineRow[];
  /** Per-serving recipe cost incl. Other lines (054), computed server-side. */
  total_cost_paisa: number;
}

export interface RecipeCoverage {
  total_items: number;
  mapped_items: number;
  coverage_percent: number;
  variant_recipes: number;
  unmapped_items: { id: string; name: string }[];
}

export interface StockCountListRow {
  id: string;
  branch_id: string;
  branch_name: string;
  /** Train 43 (G12): the count's section scope; null = all sections.
   *  total_variance_value_paisa is null when the API stripped money
   *  for a role outside the stock-value set. */
  section_id: string | null;
  section_name: string | null;
  status: "open" | "closed";
  note: string | null;
  opened_by: string;
  closed_by: string | null;
  closed_at: string | null;
  created_at: string;
  total_variance_value_paisa: number | null;
  counted_lines: number;
  total_lines: number;
}

export interface StockCountLineRow {
  ingredient_id: string;
  ingredient_name: string;
  unit: string;
  base_unit: "g" | "ml" | "pcs";
  expected_qty: number | null;
  counted_qty: number | null;
  variance_qty: number | null;
  variance_value_paisa: number | null;
}

export interface StockCountDetail {
  count: {
    id: string;
    branch_id: string;
    branch_name: string;
    section_id: string | null;
    section_name: string | null;
    status: "open" | "closed";
    note: string | null;
    closed_at: string | null;
    created_at?: string;
  };
  lines: StockCountLineRow[];
  total_variance_value_paisa: number | null;
}

/* ---- Inventory extras (017): suppliers, POs/GRN, transfers, production ---- */

export interface SupplierRow {
  id: string;
  name: string;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface PurchaseOrderLineRow {
  id: string;
  ingredient_id: string;
  ingredient_name: string;
  unit: string;
  qty_ordered: number;
  qty_received: number;
  qty_remaining: number;
  unit_cost_paisa: number;
}

export interface PurchaseOrderRow {
  id: string;
  supplier_id: string;
  supplier_name: string;
  branch_id: string;
  branch_name: string;
  status: "draft" | "ordered" | "partially_received" | "received" | "cancelled";
  expected_on: string | null;
  notes: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  lines: PurchaseOrderLineRow[];
  total_ordered_paisa: number;
  total_received_paisa: number;
  lines_fully_received: number;
  lines_total: number;
}

export interface GoodsReceiptLineRow {
  id: string;
  po_line_id: string;
  ingredient_name: string;
  unit: string;
  qty_base: number;
}

export interface GoodsReceiptRow {
  id: string;
  po_id: string;
  branch_id: string;
  note: string | null;
  created_by: string;
  created_by_name: string;
  created_at: string;
  lines: GoodsReceiptLineRow[];
}

export interface BranchTransferLineRow {
  id: string;
  ingredient_id: string;
  ingredient_name: string;
  unit: string;
  qty_base: number;
  unit_cost_paisa: number;
}

export interface BranchTransferRow {
  id: string;
  from_branch_id: string;
  from_branch_name: string;
  to_branch_id: string;
  to_branch_name: string;
  status: string;
  note: string | null;
  created_by: string;
  created_by_name: string;
  created_at: string;
  lines: BranchTransferLineRow[];
}

export interface ProductionRecipeLineRow {
  id?: string;
  ingredient_id: string;
  ingredient_name?: string;
  unit?: string;
  qty_base: number;
}

export interface ProductionRecipeRow {
  id: string;
  name: string;
  output_ingredient_id: string;
  output_ingredient_name: string;
  output_unit: string;
  output_qty_base: number;
  notes: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  lines: ProductionRecipeLineRow[];
}

export interface ProductionRunRow {
  id: string;
  recipe_id: string;
  recipe_name: string;
  branch_id: string;
  branch_name: string;
  output_ingredient_name: string;
  output_unit: string;
  batches: number;
  output_qty_base: number;
  unit_cost_paisa: number;
  created_by: string;
  created_by_name: string;
  created_at: string;
}

export interface CogsIngredientUsage {
  ingredient_id: string;
  ingredient_name: string;
  unit: string;
  qty_used: number;
  value_paisa: number;
}

export interface CogsReport {
  cogs_paisa: number;
  stock_cogs_paisa: number;
  other_cogs_paisa: number;
  gross_sales_paisa: number;
  food_cost_percent: number;
  by_ingredient: CogsIngredientUsage[];
}

/** One row of the Section Profit & Loss report (owner + accountant
 *  only — the API refuses everyone else). section_id null is the
 *  "No recipe — not in any section" unattributed row. */
export interface SectionPlRow {
  section_id: string | null;
  name: string;
  sales_paisa: number;
  spend_paisa: number;
  profit_paisa: number;
  margin_percent: number | null;
  food_cost_percent: number | null;
}

export interface SectionPlReport {
  rows: SectionPlRow[];
  totals: {
    sales_paisa: number;
    spend_paisa: number;
    profit_paisa: number;
    margin_percent: number | null;
    food_cost_percent: number | null;
  };
  unattributed_sales_paisa: number;
  unattributed_percent: number;
}

export interface StockInOutRow {
  ingredient_id: string;
  ingredient_name: string;
  unit: string;
  in_qty: number;
  in_value_paisa: number;
  out_qty: number;
  out_value_paisa: number;
  net_qty: number;
  net_value_paisa: number;
}

export interface StockInOutBreakdownEntry {
  side: "in" | "out";
  label: string;
  value_paisa: number;
}

export interface StockInOutReport {
  rows: StockInOutRow[];
  totals: {
    in_value_paisa: number;
    out_value_paisa: number;
    net_value_paisa: number;
    ingredient_lines: number;
  };
  breakdown: StockInOutBreakdownEntry[];
}

export interface VarianceSummaryRow {
  ingredients: {
    ingredient_id: string;
    name: string;
    unit: string;
    base_unit: "g" | "ml" | "pcs";
    variance_qty: number;
    variance_value_paisa: number;
    counts: number;
  }[];
  total_variance_value_paisa: number;
}
