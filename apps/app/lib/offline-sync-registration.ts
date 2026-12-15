// Token-free offline sync registration (owner Dec 16, 2026).
// The owner signs in once inside the offline app's header Sync
// popup with the live owner account. The server verifies that
// account and issues a device credential directly to the app —
// the owner never sees, copies, or pastes a token.

export interface OfflineSyncRegistrationInput {
  username: string;
  password: string;
  deviceName: string;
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
  if (!username || username.length > 200 || !password || password.length > 200) {
    return { error: "Enter the live owner username and password." };
  }
  return { username, password, deviceName };
}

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
