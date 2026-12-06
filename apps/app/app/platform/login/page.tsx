"use client";

// Platform Admin login (Phase 10, M16) — AsanTech staff only. This is
// a separate door from the restaurant login: different cookie,
// different session, and neither opens the other.

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { BrandLockup } from "../../components/icons";

export default function PlatformLoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/platform/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? `Login failed (${res.status})`);
        return;
      }
      router.push("/platform");
      router.refresh();
    } catch {
      setError("Could not reach the server");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden p-4">
      <div className="pointer-events-none absolute -left-40 -top-40 h-96 w-96 rounded-full bg-emerald-500/15 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-48 -right-32 h-[28rem] w-[28rem] rounded-full bg-emerald-700/10 blur-3xl" />
      <div className="rise relative w-full max-w-sm">
        <div className="mb-6 flex justify-center [filter:drop-shadow(0_12px_30px_rgb(16_185_129/0.30))]">
          <BrandLockup />
        </div>
        <div className="panel-sheen rounded-3xl border border-line bg-gradient-to-b from-raised/50 via-panel/95 to-panel p-7 shadow-2xl backdrop-blur-xl">
          <span className="inline-flex rounded-full bg-amber-500/12 px-3 py-1 text-xs font-semibold text-amber-300 ring-1 ring-inset ring-amber-400/20">
            AsanTech staff only
          </span>
          <h1 className="mt-3 text-xl font-bold tracking-tight text-ink">
            Platform Admin
          </h1>
          <p className="mt-1 text-sm text-muted">
            Back office — tenants, plans, suspension. Business staff sign
            in at the normal login instead.
          </p>
          <form onSubmit={submit} className="mt-6 space-y-4">
            {error && (
              <p className="rounded-xl border border-red-500/25 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-300">
                {error}
              </p>
            )}
            <label className="block text-sm font-medium text-ink2">
              Email
              <input
                type="email" required value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-line bg-inset px-3.5 py-2.5 text-base text-ink outline-none transition focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/30"
              />
            </label>
            <label className="block text-sm font-medium text-ink2">
              Password
              <input
                type="password" required value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-line bg-inset px-3.5 py-2.5 text-base text-ink outline-none transition focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/30"
              />
            </label>
            <button
              disabled={busy}
              className="w-full rounded-xl bg-grad-primary py-3 text-base font-semibold text-white shadow-glow ring-1 ring-inset ring-white/15 transition duration-200 active:scale-[0.99] disabled:opacity-50"
            >
              {busy ? "Signing in…" : "Sign in to Platform"}
            </button>
          </form>
        </div>
      </div>
    </main>
  );
}
