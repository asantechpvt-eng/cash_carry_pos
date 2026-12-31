// Server account — DB side (owner Dec 31, 2026; migration 268).
// The pure rules live in lib/server-account-core.ts; this module
// only reads the flag for the signed-in user, under RLS, in the
// same shape as lib/auth.ts resolveUserActive.

import { networkInterfaces } from "node:os";
import { withTenant } from "@asantech/db";

export {
  SERVER_API_REFUSAL,
  SERVER_LOGIN_REFUSAL,
  SERVER_PAGE_PATH,
  isOwnMachineAddress,
  serverAccountApiAllowed,
  serverGateRefuses,
  serverLoginPlaceAllowed,
  serverLoginPlaceFromRequest,
  serverLoginRefusal,
  type ServerLoginPlace,
} from "./server-account-core.ts";

let ownAddressesCache: string[] | null = null;

/**
 * This machine's own network addresses (every interface, IPv4
 * and IPv6), read once — the login route compares the counter
 * gate's stamped client address against them, so a request the
 * machine sent to ITSELF (by its LAN address, e.g. a standalone
 * test machine) counts as the main computer, while a counter's
 * address never does.
 */
export function ownMachineAddresses(): string[] {
  if (ownAddressesCache) return ownAddressesCache;
  const out: string[] = [];
  try {
    for (const list of Object.values(networkInterfaces())) {
      for (const iface of list ?? []) {
        if (iface.address) out.push(iface.address);
      }
    }
  } catch {
    /* no interfaces readable — loopback still counts as own */
  }
  ownAddressesCache = out;
  return out;
}

/**
 * Is this user the tenant's Server account? Fail-closed in the
 * caller's favour on a lookup error is the caller's choice — this
 * reader itself just answers the flag (false when the row or the
 * column is missing, e.g. a pre-268 database).
 */
export async function resolveUserServerAccount(
  tenantId: string,
  userId: string,
): Promise<boolean> {
  return withTenant(tenantId, async (client) => {
    const { rows } = await client.query<{ is_server_account: boolean }>(
      "SELECT is_server_account FROM users WHERE id = $1",
      [userId],
    );
    return rows[0]?.is_server_account === true;
  });
}
