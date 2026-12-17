// Bundle PostgreSQL 16 (Linux x64) into the Linux stage, the same
// way the Windows workflow bundles the EDB binaries: the owner
// installs ONE file and never apt-installs a database.
// Source: theseus-rs/postgresql-binaries release (self-contained
// bin/lib/share, glibc >= 2.36 = Ubuntu 24.04 / Debian 12+), SHA-256
// verified against the release .sha256 file before anything runs.
// Run from repo root after stage-linux.mjs:
//   node offline/bundle-pg-linux.mjs

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync, cpSync, existsSync, mkdirSync, readdirSync,
  readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PG_VERSION = "16.16.0";
const ASSET = `postgresql-${PG_VERSION}-x86_64-unknown-linux-gnu.tar.gz`;
const BASE = `https://github.com/theseus-rs/postgresql-binaries/releases/download/${PG_VERSION}`;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CACHE = join(ROOT, "offline", "dist", "pg-cache");
const DEST = join(ROOT, "offline", "dist", "linux-stage", "resources", "pgsql");
const KEEP_BIN = ["postgres", "initdb", "pg_ctl", "psql", "pg_dump", "pg_isready"];

async function download(url) {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`Download failed ${res.status}: ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

mkdirSync(CACHE, { recursive: true, verbatimSymlinks: true });
const tarball = join(CACHE, ASSET);
let bytes = existsSync(tarball) ? readFileSync(tarball) : null;
const shaText = (await download(`${BASE}/${ASSET}.sha256`)).toString("utf8");
const expectedSha = (shaText.match(/[0-9a-f]{64}/) || [])[0];
if (!expectedSha) throw new Error("PostgreSQL release sha256 file was unreadable.");
const shaOf = (buf) => createHash("sha256").update(buf).digest("hex");
if (!bytes || shaOf(bytes) !== expectedSha) {
  console.log(`Downloading PostgreSQL ${PG_VERSION} (Linux x64)...`);
  bytes = await download(`${BASE}/${ASSET}`);
  if (shaOf(bytes) !== expectedSha) {
    throw new Error("PostgreSQL download SHA-256 mismatch; not bundling.");
  }
  writeFileSync(tarball, bytes);
}
console.log(`PostgreSQL ${PG_VERSION} tarball verified (${bytes.length} bytes, sha256 ${expectedSha}).`);

const extractDir = join(CACHE, "extract");
rmSync(extractDir, { recursive: true, force: true });
mkdirSync(extractDir, { recursive: true, verbatimSymlinks: true });
const untar = spawnSync("tar", ["-xzf", tarball, "-C", extractDir], { encoding: "utf8" });
if (untar.status !== 0) throw new Error(`tar extract failed: ${untar.stderr}`);
// Tarball root may be the version folder or bin/lib/share directly.
let srcRoot = extractDir;
if (!existsSync(join(srcRoot, "bin", "postgres"))) {
  const inner = readdirSync(extractDir)
    .map((n) => join(extractDir, n))
    .find((d) => existsSync(join(d, "bin", "postgres")));
  if (!inner) throw new Error("PostgreSQL tarball layout not recognized (bin/postgres missing).");
  srcRoot = inner;
}

rmSync(DEST, { recursive: true, force: true });
mkdirSync(join(DEST, "bin"), { recursive: true, verbatimSymlinks: true });
for (const name of KEEP_BIN) {
  const from = join(srcRoot, "bin", name);
  if (!existsSync(from)) throw new Error(`PostgreSQL program missing in tarball: ${name}`);
  cpSync(from, join(DEST, "bin", name), { verbatimSymlinks: true });
  chmodSync(join(DEST, "bin", name), 0o755);
}
for (const dir of ["lib", "share"]) {
  if (existsSync(join(srcRoot, dir))) {
    cpSync(join(srcRoot, dir), join(DEST, dir), { recursive: true, verbatimSymlinks: true });
  }
}
for (const name of ["postgres", "initdb"]) {
  const probe = spawnSync(join(DEST, "bin", name), ["--version"], { encoding: "utf8" });
  console.log(`${name}: ${(probe.stdout || probe.stderr || "").trim()}`);
  if (probe.status !== 0) throw new Error(`Bundled ${name} does not run on this Linux.`);
}
// Absolute symlink bundle mein kabhi na jaye (doosre computer par
// libpq nahi milega aur database start nahi hoga).
const { lstatSync, readlinkSync } = await import("node:fs");
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const full = join(dir, e.name);
  if (e.isSymbolicLink()) return [full];
  return e.isDirectory() ? walk(full) : [];
});
for (const link of walk(DEST)) {
  const target = readlinkSync(link);
  if (target.startsWith("/")) throw new Error(`Absolute symlink in PostgreSQL bundle: ${link} -> ${target}`);
}
console.log(`Bundled PostgreSQL ${PG_VERSION} at ${DEST}`);
