// Server account seed rules (owner Dec 31, 2026; migration 268):
// credentials come from login.txt's Server line when present,
// else the documented defaults; a stray "Server" label on another
// account's line never renames the Server account.
import test from "node:test";
import assert from "node:assert/strict";
import {
  SERVER_ACCOUNT_DEFAULT_PASSWORD,
  SERVER_ACCOUNT_DEFAULT_PIN,
  SERVER_ACCOUNT_EMAIL,
  parseLoginFileServerEntry,
  resolveServerSeedCredentials,
  serverLoginLine,
} from "./server-account.mjs";

test("defaults when login.txt has no Server line", () => {
  const creds = resolveServerSeedCredentials(
    "Waqas (Owner): owner@offline.local / abc123 / PIN 0\nCounter 1: counter@offline.local / xyz / PIN 1\n",
  );
  assert.equal(creds.email, SERVER_ACCOUNT_EMAIL);
  assert.equal(creds.password, SERVER_ACCOUNT_DEFAULT_PASSWORD);
  assert.equal(creds.pin, SERVER_ACCOUNT_DEFAULT_PIN);
  assert.equal(creds.fromLoginFile, false);
});

test("login.txt Server line wins (owner-set credentials)", () => {
  const text = [
    "Waqas (Owner): owner@offline.local / abc123 / PIN 0",
    "Server: server@offline.local / myserverpass / PIN 4321",
    "",
  ].join("\n");
  const creds = resolveServerSeedCredentials(text);
  assert.equal(creds.password, "myserverpass");
  assert.equal(creds.pin, "4321");
  assert.equal(creds.fromLoginFile, true);
  // The plain username form ("server") is honoured too.
  const plain = resolveServerSeedCredentials("Server: server / pass9 / PIN 77\n");
  assert.equal(plain.password, "pass9");
  assert.equal(plain.pin, "77");
});

test("a Server label on another account's line is ignored", () => {
  const creds = resolveServerSeedCredentials(
    "Server Room PC: counter@offline.local / otherpass / PIN 5\n",
  );
  assert.equal(creds.fromLoginFile, false);
  assert.equal(creds.password, SERVER_ACCOUNT_DEFAULT_PASSWORD);
});

test("written login line round-trips through the parser", () => {
  const creds = resolveServerSeedCredentials(null);
  const line = serverLoginLine(creds);
  const entry = parseLoginFileServerEntry(line);
  assert.equal(entry.identifier, SERVER_ACCOUNT_EMAIL);
  assert.equal(entry.password, creds.password);
  assert.equal(entry.pin, creds.pin);
});
