// Asan — SPOKEN ALERT ANNOUNCEMENTS (owner orders, 19 Oct 2026).
//
// When an important notification lands for the signed-in user, Asan
// SPEAKS it: "Order paid. Rs 2,106 received." and the like. The
// announcement language is a per-user DEVICE setting (owner order:
// "ye agent ki settings sy hum set kr skyn") — English or Urdu,
// chosen on the Account page's AI Avatar card or in Asan's corner
// menu. Default: English. This setting governs ANNOUNCEMENTS only;
// chat answers mirror the asker's language independently
// (lib/ai/facts.ts detectLang).
//
// Figures always come from the notification row itself — the order
// number and amount its producer wrote into the title/body — never
// invented here. Kinds arrive as plain strings (the client fan-out
// carries no payload); which of them Asan speaks is decided by the
// registry's `voice` flag (lib/notification-kinds.ts voiceForKind)
// — see SPEAKABLE_KINDS below.
//
// PURE module — unit-testable under node --test.

import {
  NOTIFICATION_KINDS,
  isNotificationKind,
  voiceForKind,
} from "./notification-kinds.ts";

export type AnnouncementLang = "en" | "ur";

export const DEFAULT_ANNOUNCEMENT_LANG: AnnouncementLang = "en";

export function isAnnouncementLang(v: unknown): v is AnnouncementLang {
  return v === "en" || v === "ur";
}

export interface AnnouncementSource {
  kind: string;
  title: string;
  body: string;
}

/** Kinds Asan speaks for: exactly the kinds whose registry entry
 *  carries `voice: true` in lib/notification-kinds.ts — the sounds
 *  train's flag is the single contract (owner's spoken list:
 *  online_order, order_paid, bill_requested,
 *  staff_self_order_pending, order_voided, order_refunded,
 *  low_stock). This module READS the flags via voiceForKind(); it
 *  never redefines them, so flipping a spoken kind stays a one-line
 *  data change in the registry. Templates for other kinds remain
 *  below as data for the day their flag flips. */
export const SPEAKABLE_KINDS: ReadonlySet<string> = new Set<string>(
  NOTIFICATION_KINDS.filter((k) => voiceForKind(k)),
);

export function announcementSpeaksForKind(kind: string): boolean {
  return isNotificationKind(kind) && voiceForKind(kind);
}

// ---------------------------------------------------------------------
// Figure extraction — the producers write the order number as "#123"
// and money as "Rs 2,106.00" (lib/money formatPaisa) into the
// title/body. Speech drops the paisa decimals when they are .00.
// ---------------------------------------------------------------------

function orderNumberOf(n: AnnouncementSource): string | null {
  const m = `${n.title} ${n.body}`.match(/#(\d+)/);
  return m ? m[1] : null;
}

function amountOf(n: AnnouncementSource): string | null {
  const m = `${n.body} ${n.title}`.match(/Rs\s*([\d,]+(?:\.\d{2})?)/);
  if (!m) return null;
  return m[1].replace(/\.00$/, "");
}

/** Latin digits → Urdu-script digits (the Piper Urdu voice reads
 *  its own script's digits most reliably). Thousands commas become
 *  the Arabic thousands separator. */
export function toUrduDigits(s: string): string {
  const digits = "۰۱۲۳۴۵۶۷۸۹";
  return s.replace(/[0-9]/g, (d) => digits[Number(d)]).replace(/,/g, "٬");
}

function urduAmount(amount: string | null): string | null {
  return amount === null ? null : toUrduDigits(amount);
}

function urduNumber(num: string | null): string | null {
  return num === null ? null : toUrduDigits(num);
}

// ---------------------------------------------------------------------
// Templates — every spoken kind, both languages, real figures.
// ---------------------------------------------------------------------

const EN: Record<string, (n: AnnouncementSource) => string> = {
  order_paid: (n) => {
    const num = orderNumberOf(n);
    const amt = amountOf(n);
    const head = num ? `Order ${num} paid.` : "An order was paid.";
    return amt ? `${head} Rs ${amt} received.` : head;
  },
  online_order: (n) => {
    const num = orderNumberOf(n);
    return num
      ? `New online order received. Order ${num}. Please review it in Orders.`
      : "A new online order has arrived. Please review it in Orders.";
  },
  staff_self_order_pending: () =>
    "A staff self order is waiting for confirmation at the till.",
  bill_requested: (n) => {
    const num = orderNumberOf(n);
    return num
      ? `Bill requested for order ${num}.`
      : "A bill has been requested. Please check the tables.";
  },
  order_voided: (n) => {
    const num = orderNumberOf(n);
    const amt = amountOf(n);
    const head = num ? `Order ${num} was voided.` : "An order was voided.";
    return amt ? `${head} Rs ${amt}.` : head;
  },
  order_refunded: (n) => {
    const num = orderNumberOf(n);
    const amt = amountOf(n);
    const head = num ? `Order ${num} was refunded.` : "An order was refunded.";
    return amt ? `${head} Rs ${amt} was returned.` : head;
  },
  low_stock: () =>
    "Low stock. Some ingredients are at their reorder level — please check Inventory.",
  stock_out: () => "Out of stock. An ingredient has finished — please check Inventory.",
  kds_new: (n) => {
    const num = orderNumberOf(n);
    return num ? `New kitchen ticket for order ${num}.` : "A new kitchen ticket has arrived.";
  },
  order_preparing: (n) => {
    const num = orderNumberOf(n);
    return num ? `Order ${num} is being prepared.` : "An order is being prepared.";
  },
  order_ready: (n) => {
    const num = orderNumberOf(n);
    return num ? `Order ${num} is ready to serve.` : "An order is ready to serve.";
  },
  order_served: (n) => {
    const num = orderNumberOf(n);
    return num ? `Order ${num} has been served.` : "An order has been served.";
  },
  rider_update: () => "A rider update has arrived — please check the Delivery Board.",
  reservation_new: () => "A new reservation has been made. Please check Reservations.",
  reservation_soon: () => "A reservation is coming up soon. Please check Reservations.",
  feedback_new: () => "New customer feedback has arrived.",
  leave_requested: () => "A staff leave request is waiting for your decision in Payroll and HR.",
  session_variance: () =>
    "Till session cash variance flagged. Please review it in Reports, Theft Radar.",
  theft_flag: () => "Theft Radar flags need your review in Reports.",
  subscription_expiring: () =>
    "Your subscription is expiring soon. The POS keeps working — it only warns.",
};

const UR: Record<string, (n: AnnouncementSource) => string> = {
  order_paid: (n) => {
    const num = urduNumber(orderNumberOf(n));
    const amt = urduAmount(amountOf(n));
    const head = num ? `آرڈر ${num} ادا ہو گیا ہے۔` : "ایک آرڈر ادا ہو گیا ہے۔";
    return amt ? `${head} ${amt} روپے موصول ہوئے۔` : head;
  },
  online_order: (n) => {
    const num = urduNumber(orderNumberOf(n));
    return num
      ? `نیا آن لائن آرڈر آیا ہے۔ آرڈر نمبر ${num}۔ براہ کرم آرڈرز میں دیکھ لیں۔`
      : "ایک نیا آن لائن آرڈر آیا ہے۔ براہ کرم آرڈرز میں دیکھ لیں۔";
  },
  staff_self_order_pending: () =>
    "ایک اسٹاف سیلف آرڈر ٹل پر تصدیق کا منتظر ہے۔",
  bill_requested: (n) => {
    const num = urduNumber(orderNumberOf(n));
    return num
      ? `آرڈر ${num} کے بل کی درخواست آئی ہے۔`
      : "ایک میز سے بل کی درخواست آئی ہے۔ براہ کرم میزیں دیکھ لیں۔";
  },
  order_voided: (n) => {
    const num = urduNumber(orderNumberOf(n));
    const amt = urduAmount(amountOf(n));
    const head = num ? `آرڈر ${num} منسوخ کر دیا گیا ہے۔` : "ایک آرڈر منسوخ کر دیا گیا ہے۔";
    return amt ? `${head} رقم ${amt} روپے۔` : head;
  },
  order_refunded: (n) => {
    const num = urduNumber(orderNumberOf(n));
    const amt = urduAmount(amountOf(n));
    const head = num ? `آرڈر ${num} ریفنڈ کر دیا گیا ہے۔` : "ایک آرڈر ریفنڈ کر دیا گیا ہے۔";
    return amt ? `${head} ${amt} روپے واپس کر دیے گئے۔` : head;
  },
  low_stock: () =>
    "اسٹاک کم ہو رہا ہے۔ کچھ خام مال ختم ہونے والا ہے، براہ کرم انوینٹری دیکھ لیں۔",
  stock_out: () => "ایک خام مال ختم ہو گیا ہے۔ براہ کرم انوینٹری دیکھ لیں۔",
  kds_new: (n) => {
    const num = urduNumber(orderNumberOf(n));
    return num ? `کچن میں نیا ٹکٹ آیا ہے، آرڈر ${num}۔` : "کچن میں نیا ٹکٹ آیا ہے۔";
  },
  order_preparing: (n) => {
    const num = urduNumber(orderNumberOf(n));
    return num ? `آرڈر ${num} تیار ہو رہا ہے۔` : "ایک آرڈر تیار ہو رہا ہے۔";
  },
  order_ready: (n) => {
    const num = urduNumber(orderNumberOf(n));
    return num ? `آرڈر ${num} تیار ہے، لے جا کر دے دیں۔` : "ایک آرڈر تیار ہے۔";
  },
  order_served: (n) => {
    const num = urduNumber(orderNumberOf(n));
    return num ? `آرڈر ${num} دے دیا گیا ہے۔` : "ایک آرڈر دے دیا گیا ہے۔";
  },
  rider_update: () => "رائیڈر کی اپڈیٹ آئی ہے، ڈیلیوری بورڈ دیکھ لیں۔",
  reservation_new: () => "نئی ریزرویشن آئی ہے، ریزرویشنز دیکھ لیں۔",
  reservation_soon: () => "ایک ریزرویشن قریب ہے، ریزرویشنز دیکھ لیں۔",
  feedback_new: () => "کسٹمر کی نئی رائے آئی ہے۔",
  leave_requested: () => "ایک ملازم کی چھٹی کی درخواست آپ کے فیصلے کی منتظر ہے۔",
  session_variance: () =>
    "ٹل سیشن میں نقدی کا فرق نکلا ہے۔ براہ کرم رپورٹس میں تھیفٹ ریڈار دیکھ لیں۔",
  theft_flag: () => "تھیفٹ ریڈار پر جھنڈے لگے ہیں، رپورٹس میں دیکھ لیں۔",
  subscription_expiring: () =>
    "آپ کی سبسکرپشن ختم ہونے والی ہے۔ پی او ایس چلتا رہے گا، یہ صرف تنبیہ ہے۔",
};

/** The announcement text for one notification, in the language the
 *  device's Asan is set to. Null for kinds Asan does not speak.
 *  English falls back to the notification's own title (producers
 *  write clean English); Urdu falls back to a generic line rather
 *  than reading an English title in an Urdu voice. */
export function announcementForNotification(
  n: AnnouncementSource,
  lang: AnnouncementLang,
): string | null {
  if (!announcementSpeaksForKind(n.kind)) return null;
  const table = lang === "ur" ? UR : EN;
  const fn = table[n.kind];
  if (fn) return fn(n);
  if (lang === "ur") return "نئی اطلاع آئی ہے۔";
  const title = n.title.trim();
  return title.length > 0 ? title : "A new notification has arrived.";
}

/** The spoken greeting when Asan first appears, in the device's
 *  announcement language. */
export function spokenGreeting(lang: AnnouncementLang): string {
  return lang === "ur"
    ? "السلام علیکم، میں آسان ہوں۔ آپ کے پی او ایس کے بارے میں کچھ بھی پوچھ لیں۔"
    : "Hello, I'm Asan. Ask me anything about your POS.";
}

// ---------------------------------------------------------------------
// Retail spoken announcements (Dec 8, 2026 — Asan for Cash & Carry).
//
// Retail has no sale-paid notification kind (a row per bill would
// spam the bell), so the counter speaks through window events
// instead: the counter fires RETAIL_SALE_COMPLETED_EVENT with the
// bill's real figures right after a sale completes, and Shift Close
// fires RETAIL_DAY_CLOSE_COMPLETED_EVENT. AvatarCompanion listens
// for both and speaks them under the same voice pref + mute gate
// as the notification announcements above. No notification row is
// created by either event.
// ---------------------------------------------------------------------

export const RETAIL_SALE_COMPLETED_EVENT = "asantech:retail-sale-completed";
export const RETAIL_DAY_CLOSE_COMPLETED_EVENT =
  "asantech:retail-day-close-completed";

export interface RetailSaleCompletedDetail {
  /** Bill number assigned at completion ("" when unknown). */
  billNo: string;
  /** Bill net total, paisa. */
  totalPaisa: number;
  /** How the bill finished: paid in full, part-paid, or on credit
   *  (unpaid). Defaults to "paid". */
  kind?: "paid" | "partial" | "credit";
  /** Amount actually received, paisa (partial only). */
  givenPaisa?: number;
}

/** Paisa → "2,106" / "2,106.50" (no "Rs", no trailing .00) — the
 *  spoken templates add the currency word themselves. */
function formatAmount(paisa: number): string {
  const rs = Math.round(paisa) / 100;
  return rs.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

/** "Bill 123 paid. Rs 2,106 received." — real figures from the
 *  counter's completion event, never invented. The words match how
 *  the bill actually finished: a credit bill is "on credit", never
 *  "paid"; a part-payment names what was received of the total. */
export function retailSaleAnnouncement(
  d: RetailSaleCompletedDetail,
  lang: AnnouncementLang,
): string {
  const amt = formatAmount(d.totalPaisa);
  const given = formatAmount(d.givenPaisa ?? d.totalPaisa);
  const kind = d.kind ?? "paid";
  if (lang === "ur") {
    const num = d.billNo ? toUrduDigits(d.billNo) : null;
    if (kind === "credit") {
      const head = num
        ? `بل نمبر ${num} ادھار پر درج ہوا۔`
        : "بل ادھار پر درج ہوا۔";
      return `${head} کل ${toUrduDigits(amt)} روپے۔`;
    }
    if (kind === "partial") {
      return `جزوی ادائیگی۔ ${toUrduDigits(amt)} روپے میں سے ${toUrduDigits(given)} روپے موصول ہوئے۔`;
    }
    const head = num ? `بل نمبر ${num} ادا ہو گیا ہے۔` : "بل ادا ہو گیا ہے۔";
    return `${head} ${toUrduDigits(amt)} روپے موصول ہوئے۔`;
  }
  if (kind === "credit") {
    const head = d.billNo ? `Bill ${d.billNo} on credit.` : "Bill on credit.";
    return `${head} Total Rs ${amt}.`;
  }
  if (kind === "partial") {
    return `Partial payment. Rs ${given} received of Rs ${amt}.`;
  }
  const head = d.billNo ? `Bill ${d.billNo} paid.` : "Bill paid.";
  return `${head} Rs ${amt} received.`;
}

/** "Shift closed. The cash drawer has been counted..." */
export function retailDayCloseAnnouncement(lang: AnnouncementLang): string {
  return lang === "ur"
    ? "دن بند ہو گیا ہے۔ کیش دراز گن لیا گیا ہے اور دن کے حسابات بند کر دیے گئے ہیں۔"
    : "Shift closed. The cash drawer has been counted and the day's books are closed.";
}

/** The "Test voice" sample line, in the device's announcement
 *  language. */
export function testVoiceLine(lang: AnnouncementLang): string {
  return lang === "ur"
    ? "میں آسان ہوں۔ آواز کے اعلانات آن ہیں۔"
    : "This is Asan. Voice announcements are on.";
}
