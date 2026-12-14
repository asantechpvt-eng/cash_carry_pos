// Unit tests for the avatar prefs parse (lib/avatar-prefs.ts).
// Run: node --test lib/avatar-prefs.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  avatarPrefsKey,
  defaultAvatarPrefs,
  parseAvatarPrefs,
} from "./avatar-prefs.ts";

test("defaults: avatar on, voice OFF/mute (owner order 14 Dec 2026), English announcements, normal size, 2D style", () => {
  assert.deepEqual(defaultAvatarPrefs(), {
    voice: false,
    announceLang: "en",
    size: "normal",
    hidden: false,
    style: "2d",
  });
  assert.deepEqual(parseAvatarPrefs(null), defaultAvatarPrefs());
  assert.deepEqual(parseAvatarPrefs(""), defaultAvatarPrefs());
});

test("a stored document round-trips", () => {
  const raw = JSON.stringify({ voice: true, size: "small", hidden: true });
  assert.deepEqual(parseAvatarPrefs(raw), {
    voice: true,
    announceLang: "en",
    size: "small",
    hidden: true,
    style: "2d",
  });
});

test("announcement language: stored Urdu survives, junk degrades to English", () => {
  assert.equal(
    parseAvatarPrefs(JSON.stringify({ announceLang: "ur" })).announceLang,
    "ur",
  );
  assert.equal(
    parseAvatarPrefs(JSON.stringify({ announceLang: "roman" })).announceLang,
    "en",
  );
  // A pre-conversion stored document (no announceLang) gets the
  // English default, and its stored voice choice is respected.
  const legacy = parseAvatarPrefs(JSON.stringify({ voice: false }));
  assert.equal(legacy.announceLang, "en");
  assert.equal(legacy.voice, false);
});

test("style: 3d survives, anything else degrades to 2d", () => {
  assert.equal(
    parseAvatarPrefs(JSON.stringify({ style: "3d" })).style,
    "3d",
  );
  assert.equal(
    parseAvatarPrefs(JSON.stringify({ style: "hologram" })).style,
    "2d",
  );
  // A pre-2B stored document (no style field) keeps the 2D default.
  assert.equal(
    parseAvatarPrefs(JSON.stringify({ voice: true })).style,
    "2d",
  );
});

test("malformed storage degrades field by field, never throws", () => {
  assert.deepEqual(parseAvatarPrefs("not json"), defaultAvatarPrefs());
  assert.deepEqual(parseAvatarPrefs("[1,2]"), defaultAvatarPrefs());
  assert.deepEqual(parseAvatarPrefs("42"), defaultAvatarPrefs());
  assert.deepEqual(
    parseAvatarPrefs(JSON.stringify({ voice: "yes", size: "huge" })),
    defaultAvatarPrefs(),
  );
  assert.deepEqual(
    parseAvatarPrefs(JSON.stringify({ hidden: true, junk: 1 })),
    { voice: false, announceLang: "en", size: "normal", hidden: true, style: "2d" },
  );
});

test("the storage key is per user, role-guide style", () => {
  assert.equal(avatarPrefsKey("user-1"), "asantech:avatar:user-1");
});
