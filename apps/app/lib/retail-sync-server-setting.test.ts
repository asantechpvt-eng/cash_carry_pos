import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Sync server address (owner Dec 24, 2026): sync must move to the
// shop's own subdomain (pos.akcc.pk) by the owner's own setting in
// the offline Sync popup — the old cashcarry.asanaipos.com address
// must not be baked into the sync path on either side, and the
// server must answer registration on whichever public host the
// request arrived on.
const shell = readFileSync(
  new URL("../app/components/AppShell.tsx", import.meta.url),
  "utf8",
);
const registerRoute = readFileSync(
  new URL("../app/api/offline-sync/register/route.ts", import.meta.url),
  "utf8",
);
const main = readFileSync(
  new URL("../../../offline/desktop/main.cjs", import.meta.url),
  "utf8",
);

test("sync popup carries the owner's sync server address setting", () => {
  assert.match(shell, /Sync server address/);
  assert.match(shell, /syncRegister\?\.\(syncUsername, syncPassword, syncServer\)/);
  assert.match(shell, /serverUrl\?: string \| null/);
  assert.match(shell, /Sync server:/);
});

test("no hardcoded sync address on either side of registration", () => {
  assert.doesNotMatch(main, /cashcarry\.asanaipos\.com\/api\/offline-sync/);
  assert.doesNotMatch(registerRoute, /serverUrl: "https:\/\/cashcarry\.asanaipos\.com"/);
});

test("register route answers with the origin the request arrived on", () => {
  assert.match(registerRoute, /x-forwarded-host/);
  assert.match(registerRoute, /x-forwarded-proto/);
});
