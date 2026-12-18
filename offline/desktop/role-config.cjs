// Computer role config helpers (mix audit Dec 17, C8).
//
// The counter deviceId is this computer's identity on the main
// computer: its Counter folder/name and the owner's Connect /
// Disconnect decision are keyed by it. Switching role
// (counter -> main -> counter) or resetting the role must NEVER
// drop it — a fresh deviceId would walk straight past an owner
// disconnect and register as a brand-new counter. Pure helpers
// here (unit-tested); main.cjs owns the file.
//
// Audit Dec 18: uninstall deletes the role file (fresh install
// asks Main/Counter again), which also dropped the deviceId —
// uninstall + reinstall walked past an owner disconnect. The
// deviceId therefore also lives in its own small identity file
// that the installer never deletes; the role config reads it
// as a fallback. Role choice behaviour is unchanged: no role
// in the role file still means the Main/Counter screen.

function parseRoleConfig(raw) {
  try {
    const cfg = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!cfg || typeof cfg !== "object") return null;
    const deviceId =
      typeof cfg.deviceId === "string" && cfg.deviceId ? cfg.deviceId : null;
    if (cfg.role === "main" || cfg.role === "counter") {
      return { ...cfg, ...(deviceId ? { deviceId } : {}) };
    }
    // Role reset keeps only the device identity.
    return deviceId ? { deviceId } : null;
  } catch {
    return null;
  }
}

function deviceIdOf(raw) {
  return parseRoleConfig(raw)?.deviceId ?? null;
}

/** Config for choosing `role`, preserving any existing deviceId
 *  (and minting one for a first-run counter). Main keeps the id
 *  too, so switching back to counter is the same computer. */
function roleConfigFor(role, existingRaw, mintDeviceId) {
  const existing = parseRoleConfig(existingRaw) ?? {};
  const deviceId =
    existing.deviceId ?? (role === "counter" ? mintDeviceId() : null);
  return {
    ...existing,
    role,
    ...(deviceId ? { deviceId } : {}),
  };
}

/** Config after a role reset: no role, identity preserved. */
function resetRoleConfig(existingRaw) {
  const deviceId = deviceIdOf(existingRaw);
  return deviceId ? { deviceId } : {};
}

/** Separate identity file (device-identity.json): only the
 *  deviceId, nothing else. The installer deletes the role file
 *  on a real uninstall but never this file, so the computer
 *  keeps its identity across uninstall/reinstall. */
const DEVICE_IDENTITY_FILE_NAME = "device-identity.json";

function parseDeviceIdentity(raw) {
  try {
    const cfg = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!cfg || typeof cfg !== "object") return null;
    return typeof cfg.deviceId === "string" && cfg.deviceId
      ? cfg.deviceId
      : null;
  } catch {
    return null;
  }
}

function deviceIdentityFor(deviceId) {
  return typeof deviceId === "string" && deviceId ? { deviceId } : null;
}

/** Role config with the identity file as deviceId fallback.
 *  The role file's own deviceId wins when present; a missing
 *  role (fresh install / after uninstall) still yields only
 *  { deviceId } — never a role, so the Main/Counter choice
 *  screen shows exactly as before. */
function mergeDeviceIdentity(roleRaw, identityRaw) {
  const roleCfg = parseRoleConfig(roleRaw);
  const deviceId = roleCfg?.deviceId ?? parseDeviceIdentity(identityRaw);
  if (!roleCfg && !deviceId) return null;
  return { ...(roleCfg ?? {}), ...(deviceId ? { deviceId } : {}) };
}

module.exports = {
  parseRoleConfig,
  deviceIdOf,
  roleConfigFor,
  resetRoleConfig,
  DEVICE_IDENTITY_FILE_NAME,
  parseDeviceIdentity,
  deviceIdentityFor,
  mergeDeviceIdentity,
};
