import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tradingDayOf } from "./notification-kinds.ts";
import { usagePeriodDates } from "./section-inventory.ts";

// The midnight rule (owner decision Oct 21, 2026): the trading day IS
// the Asia/Karachi calendar date. These pins keep every embodiment of
// the definition — the SQL fragment, the JS helper, and the section
// usage periods — on the same rule, and keep the retired 04:00 shift
// from creeping back into any source file.

const here = dirname(fileURLToPath(import.meta.url)); // apps/app/lib
const appRoot = join(here, ".."); // apps/app

test("midnight rule: the SQL fragment in lib/reports.ts is the plain Karachi date", () => {
  const src = readFileSync(join(here, "reports.ts"), "utf8");
  assert.ok(
    src.includes("`(${ts} AT TIME ZONE 'Asia/Karachi')::date`"),
    "reports.ts tradingDayOf must be the calendar-date fragment",
  );
});

test("midnight rule: no 04:00 embodiment survives anywhere in app source", () => {
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === ".next") continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (
        (e.name.endsWith(".ts") || e.name.endsWith(".tsx")) &&
        !e.name.endsWith(".test.ts") &&
        !e.name.endsWith(".test.tsx")
      ) {
        const src = readFileSync(p, "utf8");
        if (
          src.includes("interval '4 hours'") ||
          src.includes("- 4 * 60 * 60 * 1000") ||
          src.includes("wall - 4")
        ) {
          offenders.push(p);
        }
      }
    }
  };
  walk(appRoot);
  assert.deepEqual(offenders, []);
});

test("midnight rule: JS helper boundary instants", () => {
  // 23:59 PKT Oct 20 → Oct 20.
  assert.equal(tradingDayOf(new Date("2026-10-20T18:59:00Z")), "2026-10-20");
  // 00:00 PKT Oct 21 sharp → Oct 21.
  assert.equal(tradingDayOf(new Date("2026-10-20T19:00:00Z")), "2026-10-21");
  // The owner's case: 02:41 PKT Oct 21 → Oct 21 (was Oct 20 pre-change).
  assert.equal(tradingDayOf(new Date("2026-10-20T21:41:00Z")), "2026-10-21");
  // 03:59 PKT Oct 21 → Oct 21 (the last minute the old rule misfiled).
  assert.equal(tradingDayOf(new Date("2026-10-20T22:59:00Z")), "2026-10-21");
  // 04:00 PKT Oct 21 → Oct 21 (unchanged either way).
  assert.equal(tradingDayOf(new Date("2026-10-20T23:00:00Z")), "2026-10-21");
});

test("midnight rule: usage periods agree with the helper", () => {
  const at = new Date("2026-10-20T21:41:00Z"); // 02:41 PKT Oct 21
  assert.equal(tradingDayOf(at), "2026-10-21");
  assert.deepEqual(usagePeriodDates("today", at), {
    from: "2026-10-21",
    to: "2026-10-21",
  });
  // Oct 21 2026 is a Wednesday — its week starts Monday Oct 19.
  assert.deepEqual(usagePeriodDates("week", at), {
    from: "2026-10-19",
    to: "2026-10-21",
  });
  assert.deepEqual(usagePeriodDates("month", at), {
    from: "2026-10-01",
    to: "2026-10-21",
  });
});
