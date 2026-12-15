import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canRegisterOfflineSyncDevice,
  parseOfflineSyncRegistration,
} from "./offline-sync-registration.ts";

test("accepts owner username/password and defaults the device name", () => {
  assert.deepEqual(
    parseOfflineSyncRegistration({ username: " owner2 ", password: "secret" }),
    { username: "owner2", password: "secret", deviceName: "Main Computer" },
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
