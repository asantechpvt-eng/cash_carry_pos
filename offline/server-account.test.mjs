// Server account seed rules (owner Dec 31, 2026; migration 268):
// credentials come from login.txt's Server line when present,
// else the documented default; a stray "Server" label on another
// account's line never renames the Server account. Username +
// password only — the PIN system was removed (owner Dec 31, 2026),
// so a trailing PIN segment in an old login.txt line is ignored.
import test from "node:test";
import assert from "node:assert/strict";
import {
  SERVER_ACCOUNT_DEFAULT_PASSWORD,
  SERVER_ACCOUNT_EMAIL,
  parseLoginFileServerEntry,
  resolveServerSeedCredentials,
  serverLoginLine,
} from "./server-account.mjs";

test("defaults when login.txt has no Server line", () => {
  const creds = resolveServerSeedCredentials(
    "Waqas (Owner): owner@offline.local / abc123\nCounter 1: counter@offline.local / xyz\n",
  );
  assert.equal(creds.email, SERVER_ACCOUNT_EMAIL);
  assert.equal(creds.password, SERVER_ACCOUNT_DEFAULT_PASSWORD);
  assert.equal(creds.pin, undefined);
  assert.equal(creds.fromLoginFile, false);
});

test("login.txt Server line wins (owner-set credentials)", () => {
  const text = [
    "Waqas (Owner): owner@offline.local / abc123",
    "Server: server@offline.local / myserverpass",
    "",
  ].join("\n");
  const creds = resolveServerSeedCredentials(text);
  assert.equal(creds.password, "myserverpass");
  assert.equal(creds.fromLoginFile, true);
  // The plain username form ("server") is honoured too.
  const plain = resolveServerSeedCredentials("Server: server / pass9\n");
  assert.equal(plain.password, "pass9");
});

test("an old Server line with a trailing PIN segment still parses its password", () => {
  const creds = resolveServerSeedCredentials(
    "Server: server@offline.local / myserverpass / PIN 4321\n",
  );
  assert.equal(creds.password, "myserverpass");
  assert.equal(creds.fromLoginFile, true);
});

test("a Server label on another account's line is ignored", () => {
  const creds = resolveServerSeedCredentials(
    "Server Room PC: counter@offline.local / otherpass\n",
  );
  assert.equal(creds.fromLoginFile, false);
  assert.equal(creds.password, SERVER_ACCOUNT_DEFAULT_PASSWORD);
});

test("written login line round-trips through the parser", () => {
  const creds = resolveServerSeedCredentials(null);
  const line = serverLoginLine(creds);
  assert.ok(!/PIN/i.test(line));
  const entry = parseLoginFileServerEntry(line);
  assert.equal(entry.identifier, SERVER_ACCOUNT_EMAIL);
  assert.equal(entry.password, creds.password);
});
