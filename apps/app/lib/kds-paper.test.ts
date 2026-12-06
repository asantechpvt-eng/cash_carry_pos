// Unit tests for the KDS paper-mode board rules (lib/kds-paper.ts).
// Run: node --test lib/kds-paper.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isPaperModeBoard,
  countTodaysTickets,
  tradingDayStartMs,
  todaysTicketsNewestFirst,
  paperSlipState,
  localSlipCardsFromOps,
  type KdsPaperTicket,
  type PaperSlipTicket,
} from "./kds-paper.ts";

function t(
  status: string,
  via: string | null,
  created_at = "2026-10-21T10:00:00.000Z",
): KdsPaperTicket {
  return { status, acknowledged_via: via, created_at };
}

test("isPaperModeBoard: paper-accepted tickets and nothing waiting in new → paper", () => {
  assert.equal(
    isPaperModeBoard([t("acknowledged", "paper_mode"), t("acknowledged", "paper_mode")]),
    true,
  );
  assert.equal(
    isPaperModeBoard([t("acknowledged", "paper_mode"), t("ready", "paper_mode")]),
    true,
  );
});

test("isPaperModeBoard: a normal KDS board never reads as paper", () => {
  assert.equal(isPaperModeBoard([t("new", null), t("acknowledged", "user")]), false);
  assert.equal(isPaperModeBoard([t("acknowledged", "user")]), false);
  assert.equal(isPaperModeBoard([t("preparing", null)]), false);
});

test("isPaperModeBoard: no tickets → not paper (the board renders as today)", () => {
  assert.equal(isPaperModeBoard([]), false);
});

test("isPaperModeBoard: switched back to a screen — a waiting 'new' ticket keeps the board actionable", () => {
  // Leftover paper-accepted tickets plus a fresh ticket born in "new"
  // (only a live kitchen screen produces those): the board must show
  // the columns, not the paper panel.
  assert.equal(
    isPaperModeBoard([t("acknowledged", "paper_mode"), t("new", null)]),
    false,
  );
});

test("countTodaysTickets: counts only tickets from the current trading day (Karachi calendar day)", () => {
  // The trading day is the Asia/Karachi calendar date (midnight rule,
  // Oct 21, 2026). Karachi Oct 21 starts at 2026-10-20T19:00:00Z.
  // now = 10:00 PKT Oct 21.
  const now = new Date("2026-10-21T05:00:00Z").getTime();
  const rows = [
    { created_at: "2026-10-20T19:30:00Z" }, // 00:30 PKT Oct 21 — in
    { created_at: "2026-10-21T04:00:00Z" }, // 09:00 PKT Oct 21 — in
    { created_at: "2026-10-20T18:30:00Z" }, // 23:30 PKT Oct 20 — out
    { created_at: "2026-10-20T10:00:00Z" }, // 15:00 PKT Oct 20 — out
  ];
  assert.equal(countTodaysTickets(rows, now), 2);
  assert.equal(
    tradingDayStartMs(now),
    new Date("2026-10-20T19:00:00Z").getTime(),
  );
});

test("countTodaysTickets: early-morning tickets belong to their own calendar date", () => {
  // The owner's case: 02:41 PKT is Oct 21 under the calendar rule
  // (the retired 04:00 rule filed it under Oct 20).
  // now = 02:41 PKT Oct 21; the day started 2026-10-20T19:00:00Z.
  const now = new Date("2026-10-20T21:41:00Z").getTime();
  const rows = [
    { created_at: "2026-10-20T20:00:00Z" }, // 01:00 PKT Oct 21 — in
    { created_at: "2026-10-20T18:00:00Z" }, // 23:00 PKT Oct 20 — out
    { created_at: "2026-10-19T20:00:00Z" }, // 01:00 PKT Oct 20 — out
  ];
  assert.equal(countTodaysTickets(rows, now), 1);
  assert.equal(
    tradingDayStartMs(now),
    new Date("2026-10-20T19:00:00Z").getTime(),
  );
});

// ---- Paper-mode slip list (Oct 23, 2026) ---------------------------

function s(
  order_status: string,
  status = "acknowledged",
  created_at = "2026-10-21T10:00:00.000Z",
): PaperSlipTicket {
  return { order_status, status, created_at };
}

test("todaysTicketsNewestFirst: keeps only today's tickets, newest first", () => {
  // now = 17:00 PKT Oct 21; the trading day started 2026-10-20T19:00Z.
  const now = new Date("2026-10-21T12:00:00Z").getTime();
  const rows = [
    { id: "a", created_at: "2026-10-21T04:00:00Z" }, // 09:00 PKT — in
    { id: "b", created_at: "2026-10-20T18:59:00Z" }, // 23:59 PKT Oct 20 — out
    { id: "c", created_at: "2026-10-21T09:30:00Z" }, // 14:30 PKT — in, newest
    { id: "d", created_at: "2026-10-20T19:00:00Z" }, // 00:00 PKT Oct 21 — in (boundary)
    { id: "e", created_at: "2026-10-19T20:00:00Z" }, // Oct 20 — out
  ];
  const out = todaysTicketsNewestFirst(rows, now);
  assert.deepEqual(out.map((r) => r.id), ["c", "a", "d"]);
  // The feed's own order is not mutated.
  assert.deepEqual(rows.map((r) => r.id), ["a", "b", "c", "d", "e"]);
});

test("todaysTicketsNewestFirst: ties keep the feed's relative order", () => {
  const now = new Date("2026-10-21T12:00:00Z").getTime();
  const rows = [
    { id: "first", created_at: "2026-10-21T06:00:00Z" },
    { id: "second", created_at: "2026-10-21T06:00:00Z" },
  ];
  assert.deepEqual(
    todaysTicketsNewestFirst(rows, now).map((r) => r.id),
    ["first", "second"],
  );
});

test("paperSlipState: open and held orders are the pay jump", () => {
  assert.deepEqual(paperSlipState(s("open")), {
    kind: "pay",
    label: "On paper slip — cooking",
  });
  assert.deepEqual(paperSlipState(s("held")), {
    kind: "pay",
    label: "On paper slip — cooking",
  });
  assert.deepEqual(paperSlipState(s("open", "served")), {
    kind: "pay",
    label: "Served ✓ — waiting for payment",
  });
});

test("paperSlipState: paid reads PAID; voided/refunded/cancelled never navigate", () => {
  assert.deepEqual(paperSlipState(s("paid")), { kind: "paid", label: "PAID" });
  assert.deepEqual(paperSlipState(s("voided", "cancelled")), {
    kind: "closed",
    label: "VOID — slip cancelled",
  });
  assert.deepEqual(paperSlipState(s("voided")), { kind: "closed", label: "VOID" });
  assert.deepEqual(paperSlipState(s("refunded")), {
    kind: "closed",
    label: "REFUNDED",
  });
  // A cancelled ticket never navigates even if its order still reads open.
  assert.equal(paperSlipState(s("open", "cancelled")).kind, "closed");
  // Unknown order states fail closed.
  assert.equal(paperSlipState(s("rejected")).kind, "closed");
});

test("localSlipCardsFromOps: today's ops for this branch, newest first", () => {
  const now = Date.parse("2026-10-23T15:00:00.000Z"); // 20:00 PKT
  const mk = (ref: string, soldAt: string, branchId: string, finalStatus: "open" | "held" | "paid") => ({
    clientRef: ref, soldAt, branchId, type: "takeaway", finalStatus,
    lines: [{ qty: 2, name: "Chicken Biryani", variantName: null, addons: [] }],
    soldTotals: { grandTotalPaisa: 70000 },
  });
  const cards = localSlipCardsFromOps([
    mk("a", "2026-10-23T10:00:00.000Z", "b1", "open"),   // 15:00 PKT today
    mk("b", "2026-10-23T12:00:00.000Z", "b1", "paid"),   // 17:00 PKT today
    mk("c", "2026-10-23T12:30:00.000Z", "b2", "open"),   // other branch
    mk("d", "2026-10-22T12:00:00.000Z", "b1", "open"),   // yesterday PKT
  ], "b1", now);
  assert.deepEqual(cards.map((c) => c.clientRef), ["b", "a"]);
  assert.equal(cards[0].items[0].qty, 2);
  assert.equal(cards[0].totalPaisa, 70000);
  assert.equal(cards[0].failed, false);
});
