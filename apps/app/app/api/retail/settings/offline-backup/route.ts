import { NextResponse } from "next/server";
import { readFile } from "node:fs/promises";
import {
  requireFeature, requireSession, unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";

// Offline app only: the launcher writes Backup/backup-status.json on
// the main computer (daily backup per system: Main Computer,
// Counter 1, Counter 2, ...). Settings shows the backup folder
// path and the last backup. On the live server there is no such
// file, so enabled=false and the card stays hidden.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "settings");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "settings_manage");
  if (permDenied) return permDenied;

  const statusFile = process.env.OFFLINE_BACKUP_STATUS_FILE;
  if (!statusFile) return NextResponse.json({ enabled: false });
  try {
    const status = JSON.parse(await readFile(statusFile, "utf8"));
    return NextResponse.json({
      enabled: true,
      backupFolder: status.backupFolder ?? process.env.OFFLINE_BACKUP_FOLDER ?? null,
      countersFolder: status.countersFolder ?? process.env.OFFLINE_COUNTERS_FOLDER ?? null,
      retentionDays: status.retentionDays ?? 14,
      lastBackupAt: status.lastBackupAt ?? null,
      lastBackupPath: status.lastBackupPath ?? null,
      systems: status.systems ?? {},
    });
  } catch {
    return NextResponse.json({
      enabled: true,
      backupFolder: process.env.OFFLINE_BACKUP_FOLDER ?? null,
      countersFolder: process.env.OFFLINE_COUNTERS_FOLDER ?? null,
      retentionDays: 14,
      lastBackupAt: null,
      lastBackupPath: null,
      systems: {},
    });
  }
}
