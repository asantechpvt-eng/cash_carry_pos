import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canRegisterOfflineSyncDevice,
  decideSyncDeviceLock,
  parseOfflineSyncRegistration,
} from "./offline-sync-registration.ts";

test("accepts owner username/password and defaults the device name", () => {
  assert.deepEqual(
    parseOfflineSyncRegistration({ username: " owner2 ", password: "secret" }),
    { username: "owner2", password: "secret", deviceName: "Main Computer", deviceKey: null },
  );
});

test("device key is accepted only in its expected shape", () => {
  const parsed = parseOfflineSyncRegistration({
    username: "owner2",
    password: "secret",
    deviceKey: "123e4567-e89b-12d3-a456-426614174000",
  });
  assert.equal("deviceKey" in parsed && parsed.deviceKey, "123e4567-e89b-12d3-a456-426614174000");
  const bad = parseOfflineSyncRegistration({
    username: "owner2",
    password: "secret",
    deviceKey: "short",
  });
  assert.equal("deviceKey" in bad && bad.deviceKey, null);
});

test("one-main-computer lock: same computer reconnects, any other is refused", () => {
  // No device yet — anyone (owner-verified) may register.
  assert.equal(
    decideSyncDeviceLock({ hasExistingDevice: false, existingDeviceKeySha256: null, presentedDeviceKeySha256: "abc" }),
    "register",
  );
  // Same computer, same key — reconnect allowed.
  assert.equal(
    decideSyncDeviceLock({ hasExistingDevice: true, existingDeviceKeySha256: "abc", presentedDeviceKeySha256: "abc" }),
    "reregister",
  );
  // Different computer — refused until the owner disconnects.
  assert.equal(
    decideSyncDeviceLock({ hasExistingDevice: true, existingDeviceKeySha256: "abc", presentedDeviceKeySha256: "xyz" }),
    "refuse",
  );
  // No key presented (old app) can never take the lock over.
  assert.equal(
    decideSyncDeviceLock({ hasExistingDevice: true, existingDeviceKeySha256: "abc", presentedDeviceKeySha256: null }),
    "refuse",
  );
  // Legacy row without a key still holds the lock.
  assert.equal(
    decideSyncDeviceLock({ hasExistingDevice: true, existingDeviceKeySha256: null, presentedDeviceKeySha256: "abc" }),
    "refuse",
  );
});

test("rejects missing or oversized credentials", () => {
  assert.deepEqual(parseOfflineSyncRegistration({ username: "owner2" }), {
    error: "Enter the live owner username and password.",
  });
  assert.deepEqual(
    parseOfflineSyncRegistration({
      username: "x".repeat(201),
      password: "secret",
    }),
    { error: "Enter the live owner username and password." },
  );
});

test("only the active owner of the pinned shop can register", () => {
  const ok = {
    tenantMatches: true,
    tenantActive: true,
    userActive: true,
    role: "owner",
  };
  assert.equal(canRegisterOfflineSyncDevice(ok), true);
  assert.equal(canRegisterOfflineSyncDevice({ ...ok, role: "counter" }), false);
  assert.equal(
    canRegisterOfflineSyncDevice({ ...ok, tenantMatches: false }),
    false,
  );
  assert.equal(
    canRegisterOfflineSyncDevice({ ...ok, tenantActive: false }),
    false,
  );
  assert.equal(
    canRegisterOfflineSyncDevice({ ...ok, userActive: false }),
    false,
  );
});
