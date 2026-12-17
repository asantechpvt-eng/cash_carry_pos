// Computer role config helpers (mix audit Dec 17, C8).
//
// The counter deviceId is this computer's identity on the main
// computer: its Counter folder/name and the owner's Connect /
// Disconnect decision are keyed by it. Switching role
// (counter -> main -> counter) or resetting the role must NEVER
// drop it — a fresh deviceId would walk straight past an owner
// disconnect and register as a brand-new counter. Pure helpers
// here (unit-tested); main.cjs owns the file.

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

module.exports = {
  parseRoleConfig,
  deviceIdOf,
  roleConfigFor,
  resetRoleConfig,
};
