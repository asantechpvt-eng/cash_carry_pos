import { redirect } from "next/navigation";
import { requireAdminSession } from "@/lib/guard";
import { resolveUserServerAccount } from "@/lib/server-account";
import ServerApp from "./ServerApp";

export const dynamic = "force-dynamic";

// Server page (owner Dec 31, 2026; migration 268): the Server
// account's ONLY screen — server status, connected counters and
// the read-only Session History. Any other signed-in account is
// sent Home; the APIs behind it are Server-account-only too
// (/api/server/*), and the app proxy confines the Server account
// to exactly those APIs.
export default async function ServerPage() {
  const session = await requireAdminSession();
  const isServer = await resolveUserServerAccount(
    session.tenantId,
    session.userId,
  ).catch(() => false);
  if (!isServer) redirect("/");
  return <ServerApp />;
}
