import { requireAdminSession, sessionBusinessType } from "@/lib/guard";
import { isRetailFamilyBusinessType } from "@/lib/business-type";
import { resolveUserRole } from "@/lib/auth";
import AdminNav from "../../components/AdminNav";
import { Card } from "../../components/ui";
import BackupManager from "./BackupManager";
import ModuleBackup from "./ModuleBackup";

export const dynamic = "force-dynamic";

export default async function BackupSettingsPage() {
  const session = await requireAdminSession();
  const role =
    session.role ?? (await resolveUserRole(session.tenantId, session.userId));
  const isOwner = role === "owner";
  // Retail-family wording: a shop, not a restaurant (035).
  const retailFamily = isRetailFamilyBusinessType(
    await sessionBusinessType(session),
  );
  const place = retailFamily ? "shop" : "restaurant";
  return (
    <main className="mx-auto w-full max-w-[1400px] space-y-6 p-6">
      <AdminNav section="settings" />
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-ink">
          Backup &amp; Import
        </h1>
        <p className="mt-1 text-sm text-muted">
          Your {place}&apos;s data belongs to you. Download a full backup
          any time, bring your setup back from one, or export and import
          each list on its own.
        </p>
      </div>
      {isOwner ? (
        <>
          <BackupManager retailFamily={retailFamily} />
          <ModuleBackup retailFamily={retailFamily} />
        </>
      ) : (
        <Card title="Owner only">
          <p className="text-sm leading-relaxed text-muted">
            Backups contain the whole {place} dataset, so downloading and
            restoring them is reserved for the {place} owner. Ask the
            owner to sign in if you need a backup.
          </p>
        </Card>
      )}
    </main>
  );
}
