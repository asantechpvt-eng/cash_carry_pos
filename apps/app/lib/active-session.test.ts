import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SINGLE_LOGIN_MESSAGE,
  STALE_AFTER_MINUTES,
  newSessionId,
} from "./active-session-core.ts";

test("single login: plain English refusal message (owner Dec 15)", () => {
  assert.equal(
    SINGLE_LOGIN_MESSAGE,
    "This account is already logged in on another device. Log out there first.",
  );
});

test("single login: stale holder releases after 30 minutes", () => {
  assert.equal(STALE_AFTER_MINUTES, 30);
});

test("single login: session ids are unique uuids", () => {
  const a = newSessionId();
  const b = newSessionId();
  assert.notEqual(a, b);
  assert.match(
    a,
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  );
});
