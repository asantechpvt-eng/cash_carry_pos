import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  buildSyncMovementCsv,
  filterSyncHistory,
  syncModeLabel,
  syncPeriodRange,
  type SyncHistoryEntry,
} from "./sync-report.ts";

// Owner Dec 24, 2026: sync popup needs a data movement report
// with every filter — today, yesterday, last week, monthly,
// custom dates, direction and category.

const entry = (
  at: string,
  sent: Record<string, number>,
  received: Record<string, number>,
  ok = true,
): SyncHistoryEntry => ({
  at,
  mode: "selected",
  ok,
  sent,
  received,
  sentTotal: Object.values(sent).reduce((a, b) => a + b, 0),
  receivedTotal: Object.values(received).reduce((a, b) => a + b, 0),
  pendingAfter: 0,
  error: null,
});

test("period presets resolve to local day bounds", () => {
  const now = new Date(2026, 11, 24, 15, 30);
  assert.equal(new Date(syncPeriodRange("today", now).from!).getDate(), 24);
  const y = syncPeriodRange("yesterday", now);
  assert.equal(new Date(y.from!).getDate(), 23);
  assert.equal(new Date(y.to!).getDate(), 24);
  assert.equal(new Date(syncPeriodRange("week", now).from!).getDate(), 18);
  assert.equal(new Date(syncPeriodRange("month", now).from!).getDate(), 1);
  const custom = syncPeriodRange("custom", now, { from: "2026-12-01", to: "2026-12-10" });
  assert.equal(new Date(custom.from!).getDate(), 1);
  assert.equal(new Date(custom.to!).getDate(), 11);
  assert.deepEqual(syncPeriodRange("all", now), { from: null, to: null });
});

test("filter: period + direction + category all apply", () => {
  const entries = [
    entry(new Date(2026, 11, 24, 9).toISOString(), { sales: 2 }, { products: 5 }),
    entry(new Date(2026, 11, 23, 9).toISOString(), { sales: 7 }, {}),
    entry(new Date(2026, 11, 24, 10).toISOString(), {}, { stock: 4 }),
  ];
  const today = syncPeriodRange("today", new Date(2026, 11, 24, 12));
  const f = filterSyncHistory(entries, { ...today });
  assert.equal(f.rows.length, 2);
  assert.equal(f.sentTotal, 2);
  assert.equal(f.receivedTotal, 9);
  const up = filterSyncHistory(entries, { direction: "up" });
  assert.equal(up.receivedTotal, 0);
  assert.equal(up.sentTotal, 9);
  const down = filterSyncHistory(entries, { direction: "down" });
  assert.equal(down.sentTotal, 0);
  assert.equal(down.receivedTotal, 9);
  const sales = filterSyncHistory(entries, { category: "sales" });
  assert.equal(sales.sentTotal, 9);
  assert.equal(sales.receivedTotal, 0);
});

test("mode labels are the popup's own words", () => {
  assert.equal(syncModeLabel("selected"), "Sync Now (Both Ways)");
  assert.equal(syncModeLabel("import-all"), "Import All from Live (Live to Offline)");
  assert.equal(syncModeLabel("upload-first"), "Upload All to Live (Offline to Online)");
  assert.equal(syncModeLabel("full-everything"), "Full Everything (Both Ways)");
});

test("progress line is mandatory in every phase, with sent and left counts", () => {
  // Owner Dec 24, 2026 (23:17 PKT): Upload par click ke baad
  // koi progress line hi nahi dikhi — the bar must render from
  // the first second and say how much went and how much is left.
  const report = readFileSync(
    new URL("../app/components/SyncReport.tsx", import.meta.url),
    "utf8",
  );
  assert.match(report, /phase === "starting"/);
  assert.match(report, /phase === "error"/);
  assert.match(report, /left`/);
  assert.match(report, /const remaining = Math\.max\(0, queued - sent\)/);
  // The old silent guard must stay gone: render whenever a
  // progress record exists, not only while running/done.
  assert.doesNotMatch(report, /if \(!running && progress\?\.phase !== "done"\) return null;/);
  const main = readFileSync(
    new URL("../../../offline/desktop/main.cjs", import.meta.url),
    "utf8",
  );
  assert.match(main, /progress,\n/);
  assert.match(main, /phase: "error"/);
});

test("full movement report opens from a clear popup button", () => {
  // Owner Dec 24, 2026 (23:21 PKT): popup mein saaf button ho
  // jahan se poori movement report khulay, filters ke sath.
  const report = readFileSync(
    new URL("../app/components/SyncReport.tsx", import.meta.url),
    "utf8",
  );
  assert.match(report, /Open full data movement report/);
  assert.match(report, /body\(200\)/);
  assert.match(report, /max-w-6xl/);
  assert.match(report, /Download CSV/);
  assert.match(report, /window\.print\(\)/);
  assert.match(report, /buildSyncMovementCsv/);
});

test("worker counts the progress total AFTER queueing, and stamps the run start", () => {
  // `before.pending` is read before queueAllMasters runs, so a
  // full upload's progress total was 0 while rows were moving.
  const worker = readFileSync(
    new URL("../../../offline/sync-worker.mjs", import.meta.url),
    "utf8",
  );
  assert.match(worker, /reporter\.start\(\)/);
  assert.match(worker, /pendingCountForAllow\(client, allowUp\)/);
  assert.doesNotMatch(worker, /reporter\.setQueuedTotal\(before\.pending \?\? 0\)/);
});

test("movement CSV download carries the same figures, one line per category", () => {
  const csv = buildSyncMovementCsv([
    {
      at: new Date(2026, 11, 24, 10).toISOString(),
      mode: "upload-first",
      ok: true,
      sent: { products: 46884, sales: 3 },
      received: {},
      error: null,
    },
  ]);
  assert.match(csv, /^Time,Mode,Status,Category,Offline to Live,Live to Offline/m);
  assert.match(csv, /Upload All to Live \(Offline to Online\),OK,products,46884,0/);
  assert.match(csv, /sales,3,0/);
});

test("every sync button name carries its direction and purpose", () => {
  // Owner Dec 24, 2026 (23:24 PKT): naming theek karo — exact
  // pata ho kis par click karna hai; progress line par bhi
  // direction likha ho.
  const report = readFileSync(
    new URL("../app/components/SyncReport.tsx", import.meta.url),
    "utf8",
  );
  assert.match(report, /Sending — Offline → Live…/);
  assert.match(report, /Receiving — Live → Offline…/);
  assert.match(report, /Test Connection to Live Server/);
  const shell = readFileSync(
    new URL("../app/components/AppShell.tsx", import.meta.url),
    "utf8",
  );
  assert.match(shell, /Upload All to Live \(Offline to Online\)/);
  assert.match(shell, /Import All from Live \(Live to Offline\)/);
  assert.match(shell, /Disconnect This Computer \(Stop Sync\)/);
  assert.match(shell, /Reconnect Main Computer \(Change Address \/ Sign In Again\)/);
});

test("the report also lives on the Reports page", () => {
  // Owner Dec 24, 2026 (23:23 PKT): Sync page se report wide
  // khulay, download/print ho, aur Reports page mein bhi ho.
  const hub = readFileSync(
    new URL("./retail-reports-hub.ts", import.meta.url),
    "utf8",
  );
  assert.match(hub, /id: "data-movement"/);
  assert.match(hub, /Data Movement Report/);
  const reportsApp = readFileSync(
    new URL("../app/retail/reports/ReportsApp.tsx", import.meta.url),
    "utf8",
  );
  assert.match(reportsApp, /"data-movement": \(\) => <DataMovementReportSection \/>/);
});

test("popup renders the report, filters, progress and connection card", () => {
  const shell = readFileSync(
    new URL("../app/components/AppShell.tsx", import.meta.url),
    "utf8",
  );
  assert.match(shell, /SyncConnectionCard/);
  assert.match(shell, /SyncProgressBar/);
  assert.match(shell, /<SyncReport history=/);
  assert.match(shell, /only from the main computer/);
  const report = readFileSync(
    new URL("../app/components/SyncReport.tsx", import.meta.url),
    "utf8",
  );
  assert.match(report, /Data movement report/);
  assert.match(report, /Test Connection/);
  assert.match(report, /only from the main computer/);
  assert.match(report, /SYNC_PERIOD_UI/);
  assert.match(report, /Offline → Live/);
  assert.match(report, /Live → Offline/);
});

test("popup progress shows per-category live Sent / Left counts (owner Dec 27)", () => {
  const report = readFileSync(
    new URL("../app/components/SyncReport.tsx", import.meta.url),
    "utf8",
  );
  // The progress view carries the run's per-category queued
  // totals and sent tallies from the worker's progress file.
  assert.match(report, /queuedByCategory\?: Record<string, number>/);
  assert.match(report, /sent\?: Record<string, number>/);
  assert.match(report, /progress\?\.queuedByCategory/);
  assert.match(report, /progress\?\.sent/);
  assert.match(report, /left\.toLocaleString\(\)\} left`/);
  const worker = readFileSync(
    new URL("../../../offline/sync-worker.mjs", import.meta.url),
    "utf8",
  );
  assert.match(worker, /setQueuedByCategory/);
  assert.match(worker, /queuedByCategory: \{ \.\.\.queuedByCategory \}/);
  assert.match(worker, /sendBatch/);
  assert.match(worker, /batchSize: 200/);
});
