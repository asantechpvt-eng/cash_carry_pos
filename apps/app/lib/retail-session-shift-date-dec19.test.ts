// Session-gate aadhi-raat bug (drive-proven Dec 19, 2026,
// REPORT-C): 00:00-03:00 PKT counter gate server shift date
// (pichla din) dekhta tha, lekin SessionCard ko calendar date
// milti thi — session next-day par khul jati, "Session ON"
// dikhta, gate band rehta, punching nahi hoti. Fix: gate card
// ko date deta hi nahi; server ek hi shift date dono ke liye
// resolve karta hai (tenant shift settings ke saath). Explicit
// date walay callers (Day Close past-day, Dashboard) unchanged.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { currentShiftDate } from "./retail-shift-time.ts";

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

test("shift date: aadhi raat ke baad session pichle shift din ki hai", () => {
  // 01:30 PKT Dec 19 = 20:30 UTC Dec 18; shift 07:00-03:00.
  assert.equal(currentShiftDate(new Date("2026-12-18T20:30:00Z")), "2026-12-18");
  // 02:59 PKT still previous shift day; 03:00 PKT new day.
  assert.equal(currentShiftDate(new Date("2026-12-18T21:59:00Z")), "2026-12-18");
  assert.equal(currentShiftDate(new Date("2026-12-18T22:00:00Z")), "2026-12-19");
  assert.equal(currentShiftDate(new Date("2026-12-19T10:00:00Z")), "2026-12-19");
});

test("counter gate SessionCard ko calendar date nahi deta", () => {
  const counter = read("../app/retail/counter/CounterApp.tsx");
  assert.ok(!counter.includes("sessionBusinessDate"), "calendar-date helper gaya");
  const gate = counter.slice(counter.indexOf("<SessionCard"));
  assert.ok(
    !/^\s*date=/m.test(gate.slice(0, 200)),
    "gate SessionCard bina date ke — server shift date",
  );
});

test("SessionCard date optional: na mile to GET/POST mein date nahi jati", () => {
  const easy = read("../app/retail/day-close/EasyDayClose.tsx");
  assert.ok(easy.includes("date?: string;"), "date prop optional");
  assert.ok(easy.includes('if (date) query.set("date", date);'));
  assert.equal(
    easy.split("...(date ? { businessDate: date } : {})").length - 1,
    2,
    "open + reopen dono businessDate sirf explicit date par bhejte hain",
  );
  // Server bina date ke shift date khud nikalta hai (GET + POST).
  const route = read("../app/api/retail/day-close/session/route.ts");
  assert.ok(route.includes("dateParam ??"), "GET shift-date fallback");
  assert.ok(route.includes("currentShiftDate(new Date(), await fetchShiftSettings(client))"));
});
