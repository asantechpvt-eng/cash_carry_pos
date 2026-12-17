#!/usr/bin/env node
// Owner-only update signer (integrity audit Dec 18, 2026).
//
// Signs a release installer with the owner's Ed25519 private key
// (same key as license keys; it never enters the repo or the app)
// and writes <installer>.sig beside it. Publish BOTH files to the
// update feed: the main computer fetches the .sig with the
// package, stores it in the LAN manifest, and every counter
// verifies the signature against the embedded public key before
// installing (offline/desktop/lan-update.cjs). Without this, the
// LAN manifest SHA-256 only proves the download was not corrupted
// — anyone on the shop network could impersonate the main
// computer and serve a different installer with a matching hash.
//
// Usage (on the owner's computer, Node installed):
//   node sign-update.mjs CashCarry-Offline-POS-Setup-1.1.82.exe --version 1.1.82
//   node sign-update.mjs <installer> --version <x.y.z> [--key path]
//
// Private key location: --key <path>, else
// $ASAN_LICENSE_PRIVATE_KEY, else
// ~/.asan-license/asan-license-private.pem (same as keygen.mjs).
//
// Once every feed release is signed, set
// UPDATE_SIGNATURE_REQUIRED = true in lan-update.cjs and rebuild:
// unsigned LAN packages will then be refused by counters.

import { createHash, createPrivateKey, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

const args = process.argv.slice(2);
const installer = args.find((a) => !a.startsWith("--") &&
  args[args.indexOf(a) - 1] !== "--version" &&
  args[args.indexOf(a) - 1] !== "--key");
function flag(name) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}
const version = flag("version");
const keyPath =
  flag("key") ||
  process.env.ASAN_LICENSE_PRIVATE_KEY ||
  join(homedir(), ".asan-license", "asan-license-private.pem");

if (!installer || !version) {
  console.error("Usage: node sign-update.mjs <installer.exe> --version <x.y.z> [--key path]");
  process.exit(1);
}

const bytes = readFileSync(installer);
const file = basename(installer);
const sha256 = createHash("sha256").update(bytes).digest("hex");
// Must match updateSignaturePayload in offline/desktop/lan-update.cjs.
const payload = Buffer.from(
  ["AK-UPDATE-1", "cash-carry-offline-pos", version, file, String(bytes.length), sha256].join("\n"),
  "utf8",
);
const privateKey = createPrivateKey(readFileSync(keyPath, "utf8"));
const signature = sign(null, payload, privateKey)
  .toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
writeFileSync(`${installer}.sig`, `${signature}\n`);
console.log(`Signed ${file} (v${version}, ${bytes.length} bytes, sha256 ${sha256})`);
console.log(`Publish both files to the update feed: ${file} and ${file}.sig`);
