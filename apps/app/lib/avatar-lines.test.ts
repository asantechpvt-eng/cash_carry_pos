// Unit tests for the avatar's kind → line / mood mapping
// (lib/avatar-lines.ts). Bubble lines are ENGLISH since the
// guide-only conversion (19 Oct 2026); the SPOKEN lines moved to
// lib/voice-announcements.ts (bilingual templates) and are tested
// there. Run: node --test lib/avatar-lines.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AVATAR_NAME,
  avatarGreetingLine,
  avatarLineForNotification,
  avatarMoodForKind,
  avatarSpeaksForKind,
} from "./avatar-lines.ts";
import { NOTIFICATION_KINDS } from "./notification-kinds.ts";

test("every known kind maps to a non-empty line", () => {
  for (const kind of NOTIFICATION_KINDS) {
    const line = avatarLineForNotification(kind, "Some title");
    assert.equal(typeof line, "string");
    assert.ok(line.length > 0, `${kind} line must not be empty`);
  }
});

test("house lines win for the headline kinds", () => {
  assert.match(avatarLineForNotification("kds_new", "ignored"), /kitchen/i);
  assert.match(avatarLineForNotification("order_ready", "ignored"), /ready/i);
  assert.match(
    avatarLineForNotification("reservation_new", "ignored"),
    /reservation/i,
  );
  assert.match(
    avatarLineForNotification("feedback_new", "ignored"),
    /feedback/i,
  );
  assert.match(
    avatarLineForNotification("online_order", "ignored"),
    /online order/i,
  );
  assert.match(
    avatarLineForNotification("order_paid", "Order #5 paid"),
    /Paid!/,
  );
});

test("stock lines carry the row's own title (the figure lives there)", () => {
  assert.ok(
    avatarLineForNotification("low_stock", "Mint Margarita low").includes(
      "Mint Margarita low",
    ),
  );
  assert.ok(
    avatarLineForNotification("stock_out", "Sugar out").includes("Sugar out"),
  );
  // …and still say something sensible when the title is empty.
  assert.ok(avatarLineForNotification("low_stock", "").length > 0);
  assert.ok(avatarLineForNotification("stock_out", "   ").length > 0);
});

test("unknown kinds fall back to the notification's own title", () => {
  assert.equal(
    avatarLineForNotification("some_future_kind", "Something new happened"),
    "Something new happened",
  );
  assert.ok(avatarLineForNotification("some_future_kind", "").length > 0);
});

test("moods: warnings concerned, good news happy, the rest calm", () => {
  for (const k of [
    "low_stock",
    "stock_out",
    "session_variance",
    "theft_flag",
    "subscription_expiring",
    "reservation_soon",
  ]) {
    assert.equal(avatarMoodForKind(k), "alert", k);
  }
  for (const k of ["online_order", "order_paid", "order_ready", "feedback_new"]) {
    assert.equal(avatarMoodForKind(k), "happy", k);
  }
  for (const k of ["kds_new", "rider_update", "reservation_new"]) {
    assert.equal(avatarMoodForKind(k), "idle", k);
  }
  assert.equal(avatarMoodForKind("nope"), "idle");
});

test("the avatar bubbles for known kinds + the paid/bill/self-order kinds", () => {
  for (const kind of NOTIFICATION_KINDS) {
    assert.equal(avatarSpeaksForKind(kind), true, kind);
  }
  assert.equal(avatarSpeaksForKind("order_paid"), true);
  assert.equal(avatarSpeaksForKind("bill_requested"), true);
  assert.equal(avatarSpeaksForKind("staff_self_order_pending"), true);
  assert.equal(avatarSpeaksForKind("bogus"), false);
});

test("greeting is English and carries the alert's own title", () => {
  const g = avatarGreetingLine("3 ingredients are at or below reorder level");
  assert.match(g, /Hello!/);
  assert.ok(g.includes("3 ingredients are at or below reorder level"));
  assert.match(avatarGreetingLine(""), /ask me anything/i);
});

test("the avatar has the plan's default name", () => {
  assert.equal(AVATAR_NAME, "Asan");
});
