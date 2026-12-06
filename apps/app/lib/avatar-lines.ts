// Avatar lines — the PURE half of the AI Avatar (Phase 1, Oct 2026;
// English since the guide-only conversion, 19 Oct 2026).
// The avatar is the FACE of the existing AI stack, not a new brain:
// this module only maps signals that already exist (notification
// kinds from lib/notification-kinds, Smart Alert titles from
// lib/ai/alerts) onto the short friendly lines the corner character
// "says" in its speech bubble, and onto the facial mood it shows
// while saying them. No data is fetched here, no figure is computed
// here — the fallback line is the notification's own title, verbatim.
//
// Panel/bubble text is ENGLISH (owner order). The SPOKEN lines no
// longer live here: announcements are bilingual templates in
// lib/voice-announcements.ts (English or Urdu, chosen in Asan's
// settings) that carry the event's real figures.

import { isNotificationKind } from "./notification-kinds.ts";

/** The avatar's name (owner may rename later; one place to change). */
export const AVATAR_NAME = "Asan";

/** Facial moods the SVG figure can show. "speaking" is not a mood of
 *  its own — while a bubble is up the mouth animates on top of the
 *  mood the line carries. */
export type AvatarMood = "idle" | "happy" | "alert";

/** Warning kinds (house warn sound in NOTIFICATION_KIND_META) get the
 *  concerned face; good-news kinds get the happy face; the rest keep
 *  the calm idle face while the mouth talks. */
const ALERT_KINDS: ReadonlySet<string> = new Set([
  "low_stock",
  "stock_out",
  "session_variance",
  "theft_flag",
  "subscription_expiring",
  "reservation_soon",
]);

const HAPPY_KINDS: ReadonlySet<string> = new Set([
  "online_order",
  "order_paid",
  "order_ready",
  "feedback_new",
]);

/** Mood for a notification kind. Unknown kinds stay idle. */
export function avatarMoodForKind(kind: string): AvatarMood {
  if (ALERT_KINDS.has(kind)) return "alert";
  if (HAPPY_KINDS.has(kind)) return "happy";
  return "idle";
}

/** The friendly line for a freshly-arrived notification. Kinds with a
 *  house line use it; everything else falls back to the row's own
 *  title (the producer already wrote it in plain words), and an
 *  empty title degrades to a neutral line rather than an empty
 *  bubble. */
export function avatarLineForNotification(kind: string, title: string): string {
  const t = (title ?? "").trim();
  switch (kind) {
    case "order_paid":
      return t ? `Paid! ${t} 💰` : "An order was just paid! 💰";
    case "online_order":
      return "A new online order has arrived! 🌐";
    case "kds_new":
      return "A new order went to the kitchen! 👨‍🍳";
    case "order_ready":
      return "An order is ready! ✅";
    case "bill_requested":
      return t ? `Bill requested: ${t} 🧾` : "A bill has been requested! 🧾";
    case "staff_self_order_pending":
      return "A staff self order is waiting for confirmation. 🧾";
    case "rider_update":
      return "A rider update has arrived — the delivery has moved on. 🛵";
    case "reservation_new":
      return "A new reservation has arrived! 📅";
    case "reservation_soon":
      return "A reservation is coming up soon — please get ready. ⏰";
    case "feedback_new":
      return "New feedback has arrived! ⭐";
    case "low_stock":
      return t
        ? `Stock is running low: ${t}`
        : "Stock is running low — please check. 📉";
    case "stock_out":
      return t
        ? `Out of stock: ${t}`
        : "Something has run out of stock! 🚫";
    case "session_variance":
      return "There's a cash difference in a session — the owner should check it. ⚠️";
    case "theft_flag":
      return "Theft Radar has raised a flag — please take a look. 🚨";
    case "subscription_expiring":
      return "A subscription reminder — nothing will be switched off, don't worry. ⏳";
    default:
      return t || "A new notification has arrived. 🔔";
  }
}

/** True when `kind` is a kind the avatar bubbles for — the
 *  registered kinds plus the order_paid / bill_requested /
 *  staff_self_order_pending kinds the sibling notification build
 *  adds (they arrive as plain strings on the fan-out). */
export function avatarSpeaksForKind(kind: string): boolean {
  return (
    isNotificationKind(kind) ||
    kind === "order_paid" ||
    kind === "bill_requested" ||
    kind === "staff_self_order_pending"
  );
}

/** The once-per-session Home greeting: the greeting plus the top
 *  Smart Alert's own title (figures and all — the alert engine
 *  computed them, the avatar only shows them here). */
export function avatarGreetingLine(firstAlertTitle: string): string {
  const t = (firstAlertTitle ?? "").trim();
  return t
    ? `Hello! ${t} — tap me for the details.`
    : "Hello! I'm Asan — ask me anything about your POS.";
}
