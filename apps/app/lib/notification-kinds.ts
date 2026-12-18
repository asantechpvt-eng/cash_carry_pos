// Notification kinds + preferences — the PURE half of the
// notification system (no DB, no DOM), shared by the server producers
// (lib/notifications.ts), the bell client (components/
// NotificationCenter.tsx), the account prefs UI, and the unit tests.
//
// One kind per producer in the owner-approved plan (Oct 2026):
//   online_order          a web-store order arrived (pending review)
//   kds_new               a KOT round fired — new kitchen ticket(s)
//   order_ready           an order's kitchen work finished
//   rider_update          rider assigned / picked up / delivered
//   reservation_new       a booking was taken
//   reservation_soon      a booking starts within 30 minutes (sweep)
//   feedback_new          a customer left feedback (public form)
//   low_stock             ingredients at/below reorder level (sweep)
//   stock_out             ingredients fully out of stock (sweep)
//   session_variance      a Theft Radar session-variance flag (sweep)
//   theft_flag            other Theft Radar flags (sweep)
//   subscription_expiring subscription expiring/expired/cancelled (sweep)
//
// Retail expiry alerts (Dec 8, 2026, owner: "alert wala ... alert
// khud e gaib ho jaya kryn thori der bd or notifications m b alerts
// show hon"):
//   expiring_soon         retail batches expiring within the tenant's
//                         warning window (sweep, one summary a day)
//
// Lifecycle completion (Oct 2026, owner: "jaha jaha alerts lgna
// chahye hr kam py alerts hota h wo hona chahye"):
//   order_preparing       the kitchen started an order (first ticket)
//   order_served          an order's tickets are all served
//   order_voided          an unpaid order was voided (owner only)
//   order_refunded        a paid order was refunded (owner only)
//   leave_requested       a staff member filed a leave request
//   advance_requested     a staff member filed an advance request
//                         (My Requests, 085, Oct 25 2026)
//
// Sound pass (Oct 2026, owner: "jb order pay ho to alerts ay sound
// k sath — or jaha jaha zruri h sound k sath notification alert bjy"):
//   order_paid            an order was paid (owner + supervisor)
//   bill_requested        a table asked for its bill (its cashier)
//   staff_self_order_pending  a staff self order awaits the cashier's
//                         confirmation (kind name fixed by the
//                         notification-sounds coordination — the
//                         action-needed sound keys off this string;
//                         kind + sound defined here, the Staff Self
//                         Orders build writes the rows)
//   staff_self_order_decided  a self order was confirmed/rejected —
//                         told to the staff member who punched it
//   owner_khata_charged   a CASHIER charged a bill to the owner's
//                         personal khata (owner only — anti-abuse:
//                         nothing lands on the owner's name silently)
//
// Section inventory (069, desi pack):
//   stock_demand_new      a section raised a stock demand — told to
//                         owner + supervisor (the people who approve)
//                         and the purchaser (071 — the buyer hears
//                         about a demand the moment it is raised)
//   stock_demand_decided  a demand was approved / rejected / received
//                         — told to the staff member who raised it;
//                         on approve, purchasers are told the demand
//                         is ready to buy; on a receive BY a
//                         purchaser, owner + supervisor are told the
//                         goods arrived (071)

export const NOTIFICATION_KINDS = [
  "online_order",
  "kds_new",
  "order_preparing",
  "order_ready",
  "order_served",
  "order_paid",
  "bill_requested",
  "staff_self_order_pending",
  "rider_update",
  "reservation_new",
  "reservation_soon",
  "feedback_new",
  "order_voided",
  "order_refunded",
  "leave_requested",
  "advance_requested",
  "staff_self_order_decided",
  "owner_khata_charged",
  "stock_demand_new",
  "stock_demand_decided",
  "low_stock",
  "stock_out",
  "expiring_soon",
  "session_variance",
  "theft_flag",
  "subscription_expiring",
] as const;

export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** The kinds a RETAIL-family tenant (retail / bakery /
 *  department_store) can ever receive — the account prefs list
 *  shows only these for retail (audit fix, Dec 6, 2026: the list
 *  rendered every restaurant kind — kitchen tickets, online
 *  orders, section demands, "Owner khata charges" — on the Cash &
 *  Carry account page, against the owner's Dec 5 rules: no
 *  restaurant mention, no Roman Urdu). Payroll requests (retail
 *  runs Payroll & HR), stock warnings, till-session flags and
 *  subscription reminders are the retail-relevant set; every
 *  order/kitchen/reservation/rider/section kind is restaurant
 *  lifecycle and never fires for a retail tenant. */
export const RETAIL_NOTIFICATION_KINDS = [
  "leave_requested",
  "advance_requested",
  "low_stock",
  "stock_out",
  "expiring_soon",
  "session_variance",
  "theft_flag",
  "subscription_expiring",
] as const satisfies readonly NotificationKind[];

/** The kinds to offer on the account prefs list for a tenant's
 *  business type (RAW value, as stored): retail family → the
 *  retail set above; EXPLICIT restaurant / desi_restaurant →
 *  every kind; unknown (a counter whose /api/me has not answered
 *  yet) → the retail set, which is a safe subset naming no
 *  restaurant lifecycle — the old everyone-else default showed
 *  kitchen-ticket kinds on the Cash & Carry account page whenever
 *  the business type was momentarily unknown (owner Dec 18,
 *  2026, same sweep as the "Restaurant Suite" sign-in). */
export function notificationKindsForBusinessType(
  businessType: unknown,
): readonly NotificationKind[] {
  if (businessType === "restaurant" || businessType === "desi_restaurant") {
    return NOTIFICATION_KINDS;
  }
  return RETAIL_NOTIFICATION_KINDS;
}

export function isNotificationKind(v: unknown): v is NotificationKind {
  return (
    typeof v === "string" &&
    (NOTIFICATION_KINDS as readonly string[]).includes(v)
  );
}

/** Sound categories (WebAudio, no files — house rule). The bell maps
 *  a category onto the shared sound engine in components/alerts.tsx:
 *  chime = two-note rise, ding = one soft chime, blip = soft double
 *  blip, warn = low double tone. */
export type NotificationSound = "chime" | "ding" | "blip" | "warn";

export interface NotificationKindMeta {
  /** Emoji glyph, the Phase-3 toast convention. */
  icon: string;
  /** Toast chip tone (components/alerts.tsx Toast["tone"]). */
  tone: "amber" | "emerald" | "sky" | "neutral";
  /** Plain label for the /account prefs list. */
  label: string;
  sound: NotificationSound;
  /** Voice alerts (owner decision, Oct 2026): the major events the
   *  assistant SPEAKS out loud, not just beeps. This flag is DATA
   *  for the voice layer (branch ai-guide-voice), which consumes
   *  the same fresh-notification stream the bell diff emits
   *  (subscribeFreshNotifications — each arrival carries the kind
   *  plus the exact title/body to speak). Nothing in the sound
   *  engine reads it, and no kind is hard-coded beep-only: adding
   *  or removing a spoken kind is a one-line data change here. */
  voice?: boolean;
}

export const NOTIFICATION_KIND_META: Record<
  NotificationKind,
  NotificationKindMeta
> = {
  online_order: { icon: "🌐", tone: "amber", label: "New online orders", sound: "chime", voice: true },
  kds_new: { icon: "👨‍🍳", tone: "amber", label: "New kitchen tickets", sound: "chime" },
  order_preparing: { icon: "🍳", tone: "sky", label: "Orders being prepared", sound: "blip" },
  order_ready: { icon: "✅", tone: "emerald", label: "Orders ready from the kitchen", sound: "ding" },
  order_served: { icon: "🍽️", tone: "emerald", label: "Orders served", sound: "ding" },
  order_paid: { icon: "💰", tone: "emerald", label: "Orders paid", sound: "chime", voice: true },
  bill_requested: { icon: "🧾", tone: "amber", label: "Bill requests", sound: "chime", voice: true },
  staff_self_order_pending: { icon: "🧾", tone: "amber", label: "Staff self orders awaiting confirmation", sound: "chime", voice: true },
  rider_update: { icon: "🛵", tone: "sky", label: "Rider assignments & deliveries", sound: "blip" },
  reservation_new: { icon: "📅", tone: "sky", label: "New reservations", sound: "blip" },
  reservation_soon: { icon: "⏰", tone: "amber", label: "Reservations starting soon", sound: "blip" },
  feedback_new: { icon: "⭐", tone: "emerald", label: "New customer feedback", sound: "blip" },
  order_voided: { icon: "❌", tone: "amber", label: "Orders voided", sound: "warn", voice: true },
  order_refunded: { icon: "↩️", tone: "amber", label: "Orders refunded", sound: "warn", voice: true },
  leave_requested: { icon: "🗓️", tone: "sky", label: "Staff leave requests", sound: "blip" },
  advance_requested: { icon: "💵", tone: "amber", label: "Staff advance requests", sound: "blip" },
  staff_self_order_decided: { icon: "🧾", tone: "emerald", label: "Staff self order decisions", sound: "ding" },
  owner_khata_charged: { icon: "📒", tone: "amber", label: "Owner credit charges", sound: "warn" },
  stock_demand_new: { icon: "📦", tone: "amber", label: "New stock demands from sections", sound: "chime" },
  stock_demand_decided: { icon: "📦", tone: "sky", label: "Stock demand decisions", sound: "ding" },
  low_stock: { icon: "📉", tone: "amber", label: "Low stock warnings", sound: "warn", voice: true },
  stock_out: { icon: "🚫", tone: "amber", label: "Out of stock warnings", sound: "warn" },
  expiring_soon: { icon: "⌛", tone: "amber", label: "Items expiring soon", sound: "warn", voice: true },
  session_variance: { icon: "⚠️", tone: "amber", label: "Till session cash variance", sound: "warn" },
  theft_flag: { icon: "🚨", tone: "amber", label: "Theft Radar flags", sound: "warn" },
  subscription_expiring: { icon: "⏳", tone: "amber", label: "Subscription reminders", sound: "warn" },
};

export function soundForKind(kind: NotificationKind): NotificationSound {
  return NOTIFICATION_KIND_META[kind].sound;
}

/** Whether the voice layer announces this kind out loud (the
 *  `voice` flag above — data for branch ai-guide-voice). */
export function voiceForKind(kind: NotificationKind): boolean {
  return NOTIFICATION_KIND_META[kind].voice === true;
}

/* ------------------------------ prefs ------------------------------ */

export interface KindPref {
  toast: boolean;
  sound: boolean;
}

export interface NotificationPrefs {
  /** Master sound mute (the bell's quick toggle writes this). */
  muted: boolean;
  /** Per-kind overrides; an absent kind means toast + sound on. */
  kinds: Partial<Record<NotificationKind, KindPref>>;
}

export function defaultPrefs(): NotificationPrefs {
  return { muted: false, kinds: {} };
}

const boolOr = (v: unknown, fallback: boolean): boolean =>
  typeof v === "boolean" ? v : fallback;

/** Lenient read of a stored prefs document (DB jsonb / API echo):
 *  anything malformed degrades to "all on" rather than breaking the
 *  bell — a corrupt prefs row must never silence a restaurant. */
export function mergePrefs(stored: unknown): NotificationPrefs {
  const out = defaultPrefs();
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) {
    return out;
  }
  const s = stored as Record<string, unknown>;
  out.muted = boolOr(s.muted, false);
  const kinds = s.kinds;
  if (kinds && typeof kinds === "object" && !Array.isArray(kinds)) {
    for (const kind of NOTIFICATION_KINDS) {
      const raw = (kinds as Record<string, unknown>)[kind];
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        const r = raw as Record<string, unknown>;
        out.kinds[kind] = {
          toast: boolOr(r.toast, true),
          sound: boolOr(r.sound, true),
        };
      }
    }
  }
  return out;
}

/** Strict validation for PUT /api/notifications/prefs: the document
 *  must be an object; `muted` a boolean when present; `kinds` an
 *  object whose keys are all known kinds and whose values carry only
 *  boolean toast/sound. Returns the fully-resolved document to store,
 *  or null when the body is invalid (the route answers 400). */
export function validatePrefsInput(body: unknown): NotificationPrefs | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  for (const key of Object.keys(b)) {
    if (key !== "muted" && key !== "kinds") return null;
  }
  if (b.muted !== undefined && typeof b.muted !== "boolean") return null;
  const out = defaultPrefs();
  out.muted = b.muted === true;
  if (b.kinds !== undefined) {
    if (!b.kinds || typeof b.kinds !== "object" || Array.isArray(b.kinds)) {
      return null;
    }
    for (const [kind, raw] of Object.entries(
      b.kinds as Record<string, unknown>,
    )) {
      if (!isNotificationKind(kind)) return null;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
      const r = raw as Record<string, unknown>;
      for (const key of Object.keys(r)) {
        if (key !== "toast" && key !== "sound") return null;
      }
      if (r.toast !== undefined && typeof r.toast !== "boolean") return null;
      if (r.sound !== undefined && typeof r.sound !== "boolean") return null;
      out.kinds[kind] = {
        toast: r.toast !== false,
        sound: r.sound !== false,
      };
    }
  }
  return out;
}

/** Effective per-kind switches for one user. The master mute governs
 *  SOUND only (it is the Phase-3 "mute order sounds" behaviour); the
 *  bell row itself is always recorded regardless of prefs. */
export function prefFor(
  prefs: NotificationPrefs,
  kind: NotificationKind,
): KindPref {
  const k = prefs.kinds[kind];
  return {
    toast: k?.toast ?? true,
    sound: !prefs.muted && (k?.sound ?? true),
  };
}

/* --------------------------- dedupe keys --------------------------- */

/** The dedupe identity stored on a row (unique per tenant+user).
 *  Plain event producers pass no dedupe (every occurrence is a real
 *  event); sweep kinds pass a subject so repeat polls never
 *  duplicate; state-transition producers (order_preparing /
 *  order_served / order_voided / order_refunded) pass the order id
 *  so a repeated transition attempt never double-alerts. */
export function dedupeKeyFor(kind: NotificationKind, subject: string): string {
  return `${kind}:${subject}`;
}

/** The current trading day (the Asia/Karachi CALENDAR date —
 *  midnight boundary, owner decision Oct 21, 2026; the same day the
 *  whole POS books sales to) as YYYY-MM-DD, computed from Karachi
 *  wall-clock parts so it is testable without a database and the
 *  browser's own timezone can never move it. */
export function tradingDayOf(at: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(at);
  const get = (t: string) => String(parts.find((p) => p.type === t)?.value ?? "");
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/* ------------------------ recipient picking ------------------------ */

export interface RoleUser {
  id: string;
  role: string;
}

/** Pure recipient resolution: the ids of `users` holding any of
 *  `roles` (case-insensitive — role names are per-tenant rows), minus
 *  the acting user (a person is never alerted about their own action,
 *  the Phase-3 rule), de-duplicated, order-stable. */
export function pickRecipientIds(
  users: RoleUser[],
  roles: readonly string[],
  excludeUserId?: string | null,
): string[] {
  const wanted = new Set(roles.map((r) => r.toLowerCase()));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const u of users) {
    if (!wanted.has(u.role.toLowerCase())) continue;
    if (excludeUserId && u.id === excludeUserId) continue;
    if (seen.has(u.id)) continue;
    seen.add(u.id);
    out.push(u.id);
  }
  return out;
}
