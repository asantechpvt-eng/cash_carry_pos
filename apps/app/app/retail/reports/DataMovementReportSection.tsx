"use client";

// Data Movement Report on the Reports page (owner Dec 24,
// 2026): the same movement report the Sync popup carries —
// what moved between the offline main computer and Live,
// which way and how much, with period / direction / category
// filters, a wide full view, download and print.
//
// The runs are recorded by the sync worker ON the main
// computer (sync-history.json), so the data comes through the
// desktop bridge (`offlineApp.syncStatus()`), exactly like the
// Sync popup. On the live website there is no bridge and no
// per-run record — the section says so plainly instead of
// showing an empty or invented report.

import { useEffect, useState } from "react";
import SyncReport from "../../components/SyncReport";
import type { SyncHistoryEntry } from "@/lib/sync-report";
import { Card, EmptyNote } from "../../components/ui";

interface SyncStatusShape {
  history?: SyncHistoryEntry[] | null;
}

export function DataMovementReportSection() {
  const [history, setHistory] = useState<SyncHistoryEntry[] | null>(null);
  const [onMainComputer, setOnMainComputer] = useState<boolean | null>(null);

  useEffect(() => {
    const bridge = (
      window as unknown as {
        offlineApp?: { syncStatus?: () => Promise<SyncStatusShape> };
      }
    ).offlineApp;
    if (!bridge?.syncStatus) {
      setOnMainComputer(false);
      return;
    }
    let live = true;
    bridge
      .syncStatus()
      .then((s) => {
        if (!live) return;
        setOnMainComputer(true);
        setHistory(s?.history ?? []);
      })
      .catch(() => {
        if (live) setOnMainComputer(false);
      });
    const t = setInterval(() => {
      bridge
        .syncStatus?.()
        .then((s) => {
          if (live) setHistory(s?.history ?? []);
        })
        .catch(() => {});
    }, 5000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);

  return (
    <Card title="Data Movement Report">
      {onMainComputer === false ? (
        <EmptyNote>
          This report is recorded on the main computer. Open the
          offline app on the main computer — Reports → Data
          Movement Report — to see every run, or open Sync there
          and press “Open full data movement report”.
        </EmptyNote>
      ) : (
        <SyncReport history={history} />
      )}
    </Card>
  );
}
