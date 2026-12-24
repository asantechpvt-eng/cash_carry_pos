// Token-free offline sync registration (owner Dec 16, 2026).
// The owner signs in once inside the offline app's header Sync
// popup with the live owner account. The server verifies that
// account and issues a device credential directly to the app —
// the owner never sees, copies, or pastes a token.

export interface OfflineSyncRegistrationInput {
  username: string;
  password: string;
  deviceName: string;
  deviceKey: string | null;
}

export function parseOfflineSyncRegistration(
  body: unknown,
): OfflineSyncRegistrationInput | { error: string } {
  const raw = (body ?? {}) as Record<string, unknown>;
  const username =
    typeof raw.username === "string" ? raw.username.trim() : "";
  const password = typeof raw.password === "string" ? raw.password : "";
  const deviceName =
    typeof raw.deviceName === "string" && raw.deviceName.trim()
      ? raw.deviceName.trim().slice(0, 80)
      : "Main Computer";
  // Per-computer device key (owner Dec 24, 2026): a persistent
  // random key the desktop app keeps in its data folder. It is
  // NOT a credential the owner ever sees — it only proves
  // "same computer as before" for the one-main-computer lock.
  const deviceKey =
    typeof raw.deviceKey === "string" && /^[A-Za-z0-9-]{16,128}$/.test(raw.deviceKey)
      ? raw.deviceKey
      : null;
  if (!username || username.length > 200 || !password || password.length > 200) {
    return { error: "Enter the live owner username and password." };
  }
  return { username, password, deviceName, deviceKey };
}

/** The one-main-computer lock (owner Dec 24, 2026): the sync
 *  connection belongs to ONE main computer only. A register
 *  from a second system is clearly refused until the owner
 *  disconnects the first one himself.
 *
 *  - no device yet                       -> register
 *  - existing device, SAME computer key  -> reregister (the
 *    same main computer reconnecting; its token rotates)
 *  - existing device, any other case     -> refuse. A legacy
 *    row with no key also holds the lock: the owner clears it
 *    once from Live (Disconnect Main Computer). An old app
 *    version presenting no key can never take the lock over. */
export type SyncDeviceLockDecision = "register" | "reregister" | "refuse";

export function decideSyncDeviceLock(input: {
  hasExistingDevice: boolean;
  existingDeviceKeySha256: string | null;
  presentedDeviceKeySha256: string | null;
}): SyncDeviceLockDecision {
  if (!input.hasExistingDevice) return "register";
  if (
    input.presentedDeviceKeySha256 &&
    input.existingDeviceKeySha256 &&
    input.presentedDeviceKeySha256 === input.existingDeviceKeySha256
  ) {
    return "reregister";
  }
  return "refuse";
}

export const SYNC_DEVICE_LOCKED_ERROR =
  "Sync is already connected to one main computer for this shop, so this computer cannot connect. To connect this computer, first disconnect the other one: on Live, open Sync and press Disconnect Main Computer — or disconnect from that computer itself. Then try again.";

export function canRegisterOfflineSyncDevice(input: {
  tenantMatches: boolean;
  tenantActive: boolean;
  userActive: boolean;
  role: string | null;
}): boolean {
  return (
    input.tenantMatches &&
    input.tenantActive &&
    input.userActive &&
    input.role === "owner"
  );
}
