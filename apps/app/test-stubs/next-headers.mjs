// Minimal next/headers stand-in for unit tests (see test-loader.mjs).
// The code under test never reads a session cookie — cookies() is
// only imported by lib/auth.ts. It throws when called, so a test
// can never silently pass on stubbed session behaviour.
export async function cookies() {
  throw new Error("cookies() is not available in unit tests");
}

export async function headers() {
  throw new Error("headers() is not available in unit tests");
}
