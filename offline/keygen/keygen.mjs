#!/usr/bin/env node
// Owner-only license keygen (owner Dec 16, 2026).
//
// The PRIVATE signing key lives ONLY on the owner's computer —
// never in this repo, never in the app. The app carries just the
// public verify key (offline/desktop/license.cjs) and checks keys
// offline. Anyone without the private key cannot make a valid key.
//
// Usage (on the owner's computer, Node installed):
//   node keygen.mjs trial --shop "Alkareem Cash and Carry"
//   node keygen.mjs month --shop "Alkareem Cash and Carry"
//   node keygen.mjs month --shop "Shop Name" --machine XXXX-XXXX-XXXX-XXXX
//
//   trial = 15 days from today. month = 1 calendar month.
//   --machine binds the key to one computer (the machine code is
//   shown on the POS renewal screen). Without it the key works on
//   any one computer it is entered on.
//
// Private key location: --key <path>, else $ASAN_LICENSE_PRIVATE_KEY,
// else ~/.asan-license/asan-license-private.pem
//
// `node keygen.mjs init` makes a NEW key pair. Only do that if the
// private key is lost: the app must then be rebuilt with the new
// public key it prints, and old keys stop working.

import { generateKeyPairSync, sign, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const args = process.argv.slice(2);
const command = args[0];
function flag(name) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}
const keyPath =
  flag("key") ||
  process.env.ASAN_LICENSE_PRIVATE_KEY ||
  join(homedir(), ".asan-license", "asan-license-private.pem");

if (command === "init") {
  if (existsSync(keyPath) && !args.includes("--force")) {
    console.error(`Private key already exists: ${keyPath}`);
    console.error("Use --force only if it is lost. A new pair needs an app rebuild with the new public key; old keys stop working.");
    process.exit(1);
  }
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  mkdirSync(dirname(keyPath), { recursive: true });
  writeFileSync(keyPath, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  console.log(`Private key written (keep secret, back it up): ${keyPath}`);
  console.log("Public key — embed in offline/desktop/license.cjs, then rebuild the app:");
  console.log(publicKey.export({ type: "spki", format: "pem" }));
  process.exit(0);
}

if (command !== "trial" && command !== "month") {
  console.error('Usage: node keygen.mjs trial|month --shop "Shop Name" [--machine CODE] [--key path]');
  console.error("       node keygen.mjs init   (new key pair — only if the private key is lost)");
  process.exit(1);
}
const shop = flag("shop");
if (!shop) {
  console.error('Missing --shop "Shop Name"');
  process.exit(1);
}
if (!existsSync(keyPath)) {
  console.error(`Private key not found: ${keyPath}`);
  console.error("Copy asan-license-private.pem there, or pass --key <path>.");
  process.exit(1);
}
const machine = flag("machine");
const now = new Date();
const expiry = new Date(now);
if (command === "trial") expiry.setDate(expiry.getDate() + 15);
else expiry.setMonth(expiry.getMonth() + 1);

const payload = {
  v: 1,
  shop,
  plan: command,
  iat: Math.floor(now.getTime() / 1000),
  exp: Math.floor(expiry.getTime() / 1000),
  id: randomUUID(),
  ...(machine ? { machine: machine.trim().toUpperCase() } : {}),
};
const payloadBytes = Buffer.from(JSON.stringify(payload), "utf8");
const signature = sign(null, payloadBytes, readFileSync(keyPath, "utf8"));
const key = `AK1.${payloadBytes.toString("base64url")}.${signature.toString("base64url")}`;
console.log(`Shop:    ${shop}`);
console.log(`Plan:    ${command === "trial" ? "Trial (15 days)" : "1 month"}`);
console.log(`Expires: ${expiry.toDateString()}`);
if (machine) console.log(`Machine: ${payload.machine}`);
console.log("");
console.log(key);
