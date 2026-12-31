"use client";

// /account — "Account & PIN". Reachable by EVERY signed-in role from
// the AppShell user chip (it deliberately does NOT live under
// /settings, which cashiers and other staff never see). This is where
// a user whose account has no PIN — e.g. a platform-onboarded owner —
// creates one, and where anyone changes an existing PIN. The actual
// write goes through POST /api/auth/pin/set, which demands proof of
// ownership (account password for a first PIN; current PIN or
// password for a change) — see that route for the rules.
//
// The page also carries the staff member's own leave card (staff
// pack, 031): requests go through the self-scoped
// /api/payroll/leaves/mine routes — a token can only ever file for
// itself; the owner approves in Payroll & HR.

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api, apiGet } from "@/lib/client";
import { fetchWithRetries } from "@/lib/connectivity";
import { deviceStorage, loadBootIdentity } from "@/lib/boot-identity";
import {
  Card,
  EmptyNote,
  ErrorBox,
  Field,
  SidebarBackButton,
  btnCls,
  inputCls,
} from "../components/ui";
import {
  NOTIFICATION_KIND_META,
  mergePrefs,
  notificationKindsForBusinessType,
  type NotificationKind,
  type NotificationPrefs,
} from "@/lib/notification-kinds";
import {
  AVATAR_PREFS_EVENT,
  defaultAvatarPrefs,
  loadAvatarPrefs,
  saveAvatarPrefs,
  type AvatarPrefs,
} from "@/lib/avatar-prefs";
import { AVATAR_NAME } from "@/lib/avatar-lines";
import { playTestSound } from "../components/alerts";
import MyMoneyCard from "../components/MyMoneyCard";
import { SalarySlipOverlay, type SalarySlipData } from "../payroll/SalarySlip";
import MyAttendanceCard from "../components/MyAttendanceCard";

interface MyLeave {
  id: string; from_date: string; to_date: string;
  reason: string | null; status: string; decider_name: string | null;
}

interface Me {
  tenant: { name: string; slug: string } | null;
  user: { full_name: string; email: string } | null;
  role: string | null;
  pinSet: boolean;
  /** False when this identity came from the device boot cache and
   *  /api/me has not answered yet — whether a PIN exists is then
   *  unknown, and the PIN card must not claim "no PIN yet". */
  pinSetKnown: boolean;
  businessType: string | null;
}

const pinFieldProps = {
  type: "password",
  inputMode: "numeric",
  autoComplete: "one-time-code",
  minLength: 4,
  maxLength: 6,
  pattern: "\\d{1,6}",
} as const;

function digitsOnly(v: string) {
  return v.replace(/\D/g, "").slice(0, 6);
}

export default function AccountPage() {
  const [me, setMe] = useState<Me | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sessionEnded, setSessionEnded] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [currentPin, setCurrentPin] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    // Boot-cache identity first (owner Dec 18, 2026: a counter
    // opening Account & PIN got a dead "Could not load your
    // account" from one bare fetch): the card renders who this
    // device last signed in as while /api/me revalidates, exactly
    // like the shell boots. The cache grants nothing — PIN writes
    // still prove ownership on the server.
    const cached = loadBootIdentity(deviceStorage);
    if (cached && (cached.user || cached.tenant)) {
      setMe((m) =>
        m?.pinSetKnown
          ? m
          : {
              tenant: cached.tenant
                ? { name: cached.tenant.name, slug: cached.tenant.slug }
                : null,
              user: cached.user
                ? {
                    full_name: cached.user.full_name,
                    email: cached.user.email,
                  }
                : null,
              role: cached.role,
              pinSet: false,
              pinSetKnown: false,
              businessType:
                typeof cached.businessType === "string"
                  ? cached.businessType
                  : null,
            },
      );
    }
    // Bounded + retried, like the shell's identity probe: one slow
    // answer from the main computer must not dead-end this page.
    fetchWithRetries("/api/me", {}, { attempts: 3, timeoutMs: 4000 })
      .then(async (r) => {
        if (cancelled) return;
        if (r.status === 401) {
          // Session over (single-login claim moved to another
          // system, force logout, expiry): say so plainly with the
          // way back in, instead of "Could not load your account".
          setSessionEnded(true);
          setLoadError(null);
          return;
        }
        if (!r.ok) throw new Error(`me ${r.status}`);
        const d = await r.json();
        if (cancelled || !d) return;
        setSessionEnded(false);
        setLoadError(null);
        setMe({
          tenant: d.tenant ?? null,
          user: d.user ?? null,
          role: typeof d.role === "string" ? d.role : null,
          pinSet: Boolean(d.pinSet),
          pinSetKnown: true,
          businessType: typeof d.businessType === "string" ? d.businessType : null,
        });
      })
      .catch(() => {
        if (!cancelled) {
          setLoadError(
            "Could not load your account. Check the connection to the main computer, then try again.",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (pin !== confirmPin) {
      setError("The two PINs do not match");
      return;
    }
    if ((!me?.pinSetKnown || me?.pinSet) && !currentPin && !password) {
      setError("Enter your current PIN or your account password");
      return;
    }
    if (me?.pinSetKnown && !me.pinSet && !password) {
      setError("Enter your account password");
      return;
    }
    setBusy(true);
    try {
      await api("/api/auth/pin/set", {
        method: "POST",
        body: JSON.stringify({
          pin,
          ...(me?.pinSetKnown && !me.pinSet
            ? { password }
            : {
                ...(currentPin ? { currentPin } : {}),
                ...(password ? { password } : {}),
              }),
        }),
      });
      setNotice("PIN saved — this session is unlocked with your new PIN.");
      setMe((m) => (m ? { ...m, pinSet: true, pinSetKnown: true } : m));
      setPin("");
      setConfirmPin("");
      setCurrentPin("");
      setPassword("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save your PIN");
    } finally {
      setBusy(false);
    }
  }

  const hasPin = me?.pinSet ?? false;

  return (
    <main className="mx-auto w-full max-w-[900px] p-6">
      <header className="flex flex-wrap items-center gap-3">
        {!me ? (
          <span className="inline-flex h-11 w-11 shrink-0" aria-hidden="true" />
        ) : me.businessType === "restaurant" ||
          me.businessType === "desi_restaurant" ? (
          <Link href="/" className="inline-flex min-h-10 items-center text-sm text-muted hover:text-ink">
            ← Home
          </Link>
        ) : (
          <SidebarBackButton />
        )}
        <h1 className="text-xl font-semibold">Account &amp; PIN</h1>
      </header>

      <div className="mt-5 space-y-5">
        <Card title="Your account">
          {sessionEnded ? (
            <div className="mb-4 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3.5 py-2.5 text-sm text-amber-200">
              <p>
                Your sign-in session has ended — this account may have
                signed in on another system. Sign in again to manage
                your PIN.
              </p>
              <Link
                href="/login"
                className="mt-2 inline-flex min-h-10 items-center rounded-lg bg-[#9c4a44] px-4 py-2 font-semibold text-white"
              >
                Sign in again
              </Link>
            </div>
          ) : loadError ? (
            <div className="mb-4">
              <ErrorBox error={loadError} />
              <button
                type="button"
                onClick={() => {
                  setLoadError(null);
                  setReloadKey((k) => k + 1);
                }}
                className="mt-2 inline-flex min-h-10 items-center rounded-lg border border-line bg-raised px-4 py-2 text-sm font-semibold text-ink"
              >
                Try again
              </button>
            </div>
          ) : null}
          {!me ? (
            loadError || sessionEnded ? null : (
              <p className="text-sm text-muted">Loading…</p>
            )
          ) : (
            <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-faint">Name</dt>
                <dd className="mt-0.5 font-medium text-ink">
                  {me.user?.full_name ?? "—"}
                </dd>
              </div>
              <div>
                <dt className="text-faint">Email</dt>
                <dd className="mt-0.5 font-medium text-ink">
                  {me.user?.email ?? "—"}
                </dd>
              </div>
              <div>
                <dt className="text-faint">Role</dt>
                <dd className="mt-0.5 font-medium capitalize text-ink">
                  {me.role ?? "—"}
                </dd>
              </div>
              <div>
                <dt className="text-faint">{me.businessType === "restaurant" || me.businessType === "desi_restaurant" ? "Restaurant" : "Shop"}</dt>
                <dd className="mt-0.5 font-medium text-ink">
                  {me.tenant?.name ?? "—"}
                </dd>
              </div>
              <div>
                <dt className="text-faint">PIN</dt>
                <dd className="mt-0.5 font-medium text-ink">
                  {!me.pinSetKnown ? "—" : hasPin ? "Set" : "Not set yet"}
                </dd>
              </div>
            </dl>
          )}
        </Card>

        <Card title={!me?.pinSetKnown ? "Set or change your PIN" : hasPin ? "Change your PIN" : "Set your PIN"}>
          <p className="text-sm text-muted">
            {!me?.pinSetKnown
              ? "Your PIN unlocks this session and proves money actions are yours. Choose a PIN (1–6 digits) and prove this account is yours with your current PIN or your account password."
              : hasPin
                ? "Your PIN unlocks this session and proves money actions are yours. To change it, prove this account is yours with your current PIN or your account password."
                : "You have no PIN yet. Without one, PIN-protected areas stay locked. Choose a PIN (1–6 digits) and prove this account is yours with your account password."}
          </p>
          <form onSubmit={onSubmit} className="mt-4 space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label={!me?.pinSetKnown || hasPin ? "New PIN" : "PIN"}>
                <input
                  {...pinFieldProps}
                  required
                  value={pin}
                  onChange={(e) => setPin(digitsOnly(e.target.value))}
                  className={inputCls}
                />
              </Field>
              <Field label="Confirm PIN">
                <input
                  {...pinFieldProps}
                  required
                  value={confirmPin}
                  onChange={(e) => setConfirmPin(digitsOnly(e.target.value))}
                  className={inputCls}
                />
              </Field>
            </div>
            {!me?.pinSetKnown || hasPin ? (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field label="Current PIN (or use your password →)">
                  <input
                    {...pinFieldProps}
                    value={currentPin}
                    onChange={(e) => setCurrentPin(digitsOnly(e.target.value))}
                    className={inputCls}
                  />
                </Field>
                <Field label="Account password (or use your PIN ←)">
                  <input
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className={inputCls}
                  />
                </Field>
              </div>
            ) : (
              <Field label="Account password">
                <input
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={inputCls}
                />
              </Field>
            )}
            <ErrorBox error={error} />
            {notice && (
              <p className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300">
                {notice}
              </p>
            )}
            <button
              type="submit"
              disabled={busy || pin.length < 1 || confirmPin.length < 1}
              className={btnCls}
            >
              {busy ? "Saving…" : !me?.pinSetKnown ? "Save PIN" : hasPin ? "Change PIN" : "Set PIN"}
            </button>
          </form>
        </Card>

        <MyLeaveCard />
        <MyAttendanceCard />
        <MyAdvancesCard />
        <MyBonusesCard />
        <MyMoneyCard />
        <MyRiderWorkCard />
        <NotificationsCard businessType={me?.businessType} />
        <AvatarCard businessType={me?.businessType} />
      </div>
    </main>
  );
}

interface MyAdvance {
  id: string; given_on: string; amount_paisa: number; note: string | null;
  status: string; settled_paisa: number; outstanding_paisa: number;
}
interface MyAdvancesView {
  advances: MyAdvance[];
  outstanding_paisa: number;
  last_settlement: { period: string; amount_paisa: number; settled_at: string } | null;
}

// My Advances — VIEW ONLY, like My Attendance above. My own salary
// advances: what I took, what the last salary settled, what I still
// owe. Only I can see this (and the owner, in Payroll & HR) — my
// manager cannot, and I cannot change anything here.
function MyAdvancesCard() {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [view, setView] = useState<MyAdvancesView | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiGet<MyAdvancesView>("/api/payroll/advances/mine")
      .then((d) => { if (!cancelled) { setView(d); setAvailable(true); } })
      .catch(() => { if (!cancelled) setAvailable(false); });
    return () => { cancelled = true; };
  }, []);

  if (available === false) return null;
  const rs = (p: number) =>
    `Rs ${(p / 100).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return (
    <Card title="My Advances">
      {!view ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : view.advances.length === 0 ? (
        <EmptyNote>You have no salary advances.</EmptyNote>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap gap-2 text-sm">
            <span className="rounded-full bg-inset px-2.5 py-0.5 text-xs font-semibold text-ink2">
              Still owed: {rs(view.outstanding_paisa)}
            </span>
            {view.last_settlement && (
              <span className="rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-xs font-semibold text-emerald-300">
                Last salary ({view.last_settlement.period}) settled {rs(view.last_settlement.amount_paisa)}
              </span>
            )}
          </div>
          <div className="divide-y divide-line">
            {view.advances.map((a) => (
              <div key={a.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <span className="w-24 font-medium">{a.given_on}</span>
                <span>{rs(a.amount_paisa)}</span>
                {a.note && <span className="text-muted">{a.note}</span>}
                <span className="ml-auto text-xs text-muted">
                  {a.status === "settled" || a.outstanding_paisa === 0
                    ? "Settled"
                    : `Settled ${rs(a.settled_paisa)} · Owed ${rs(a.outstanding_paisa)}`}
                </span>
              </div>
            ))}
          </div>
          <p className="mt-3 text-xs text-muted">
            Advances are settled from your salary, oldest first; anything left carries to the
            next month. This is a view of your own record — only the owner can change it.
          </p>
        </>
      )}
    </Card>
  );
}

interface MyBonus { id: string; period: string; amount_paisa: number; note: string | null; given_on: string }

// My Bonuses — VIEW ONLY, self-scoped like My Advances. Source is
// the canonical payroll bonus record (payroll_adjustments,
// kind='bonus') — the same rows the salary sheet pays out.
function MyBonusesCard() {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [month, setMonth] = useState(() =>
    new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Karachi" }).slice(0, 7));
  const [data, setData] = useState<{ bonuses: MyBonus[]; period_total_paisa: number; total_paisa: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiGet<{ bonuses: MyBonus[]; period_total_paisa: number; total_paisa: number }>(
      `/api/payroll/bonuses/mine?month=${month}`,
    )
      .then((d) => { if (!cancelled) { setData(d); setAvailable(true); } })
      .catch(() => { if (!cancelled) setAvailable(false); });
    return () => { cancelled = true; };
  }, [month]);

  if (available === false) return null;
  const rs = (p: number) =>
    `Rs ${(p / 100).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return (
    <Card title="My Bonuses" action={
      <input type="month" className={inputCls} value={month} onChange={(e) => setMonth(e.target.value)} />
    }>
      {!data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : data.bonuses.length === 0 ? (
        <EmptyNote>No bonus this month. All-time bonuses: {rs(data.total_paisa)}.</EmptyNote>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap gap-2 text-sm">
            <span className="rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-xs font-semibold text-emerald-300">
              This month: {rs(data.period_total_paisa)}
            </span>
            <span className="rounded-full bg-inset px-2.5 py-0.5 text-xs font-semibold text-ink2">
              All time: {rs(data.total_paisa)}
            </span>
          </div>
          <div className="divide-y divide-line">
            {data.bonuses.map((b) => (
              <div key={b.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <span className="w-24 font-medium">{b.given_on}</span>
                <span>{rs(b.amount_paisa)}</span>
                {b.note && <span className="text-muted">{b.note}</span>}
              </div>
            ))}
          </div>
          <p className="mt-3 text-xs text-muted">
            Bonuses are added by the owner and paid with your salary. This view is read-only.
          </p>
        </>
      )}
    </Card>
  );
}


interface RiderDayView {
  trading_day: string; delivered_count: number; cod_cash_paisa: number;
  fees_earned_paisa: number; settled: boolean;
}
interface RiderWorkSelf {
  is_rider: boolean;
  days?: RiderDayView[];
  summary?: { deliveries: number; fees_earned_paisa: number; cod_in_hand_paisa: number; net_to_settle_paisa: number };
  today_summary?: { deliveries: number; fees_earned_paisa: number; cod_in_hand_paisa: number };
}

// My Deliveries & Earnings — riders only (the card hides itself for
// everyone else). My own work only: deliveries, fees earned, COD
// still in my hand, settlement status. The rider keeps landing on
// the Rider page for the work itself; this is the record view.
function MyRiderWorkCard() {
  const [data, setData] = useState<RiderWorkSelf | null>(null);
  const [month, setMonth] = useState(() =>
    new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Karachi" }).slice(0, 7));

  useEffect(() => {
    let cancelled = false;
    apiGet<RiderWorkSelf>(`/api/rider/work/mine?month=${month}`)
      .then((d) => { if (!cancelled) setData(d); })
      .catch(() => { if (!cancelled) setData({ is_rider: false }); });
    return () => { cancelled = true; };
  }, [month]);

  if (!data || !data.is_rider || !data.summary || !data.today_summary) return null;
  const rs = (p: number) =>
    `Rs ${(p / 100).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const s = data.summary;
  const t = data.today_summary;
  return (
    <Card title="My Deliveries & Earnings" action={
      <input type="month" className={inputCls} value={month} onChange={(e) => setMonth(e.target.value)} />
    }>
      <div className="mb-3 flex flex-wrap gap-2 text-sm">
        <span className="rounded-full bg-inset px-2.5 py-0.5 text-xs font-semibold text-ink2">
          Today: {t.deliveries} deliveries · fees {rs(t.fees_earned_paisa)}
        </span>
        <span className="rounded-full bg-inset px-2.5 py-0.5 text-xs font-semibold text-ink2">
          Month: {s.deliveries} deliveries · fees {rs(s.fees_earned_paisa)}
        </span>
        <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-xs font-semibold text-amber-300">
          COD in hand: {rs(s.cod_in_hand_paisa)} · to settle {rs(s.net_to_settle_paisa)}
        </span>
      </div>
      {(data.days ?? []).length === 0 ? (
        <EmptyNote>No deliveries this month.</EmptyNote>
      ) : (
        <div className="divide-y divide-line">
          {(data.days ?? []).map((d) => (
            <div key={d.trading_day} className="flex flex-wrap items-center gap-2 py-2 text-sm">
              <span className="w-28 font-medium">{d.trading_day}</span>
              <span>{d.delivered_count} deliveries</span>
              <span className="text-muted">COD {rs(d.cod_cash_paisa)} · fees {rs(d.fees_earned_paisa)}</span>
              <span className={`ml-auto text-xs font-semibold ${d.settled ? "text-emerald-300" : "text-amber-300"}`}>
                {d.settled ? "Settled" : "Pending settlement"}
              </span>
            </div>
          ))}
        </div>
      )}
      <p className="mt-3 text-xs text-muted">
        Settled days are final. This is your own record only — no other rider's work is visible here.
      </p>
    </Card>
  );
}

function MyLeaveCard() {
  const [leaves, setLeaves] = useState<MyLeave[]>([]);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = await apiGet<{ leaves: MyLeave[] }>("/api/payroll/leaves/mine");
      setLeaves(d.leaves);
      setAvailable(true);
    } catch {
      // Payroll feature off for this tenant (403) or unreachable: the
      // card hides — leave requests are a Payroll & HR feature.
      setAvailable(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function request(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null); setNotice(null);
    try {
      await api("/api/payroll/leaves/mine", {
        method: "POST",
        body: JSON.stringify({ fromDate: from, toDate: to, reason: reason || null }),
      });
      setNotice("Leave requested — your manager will approve or reject it in Payroll & HR.");
      setFrom(""); setTo(""); setReason("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send the request");
    } finally { setBusy(false); }
  }

  if (!available) return null;
  return (
    <Card title="My leave">
      <p className="text-sm text-muted">
        Request leave for yourself. Approved leave shows as “On leave” on your
        attendance and never deducts from salary.
      </p>
      <form onSubmit={request} className="mt-4 grid gap-3 sm:grid-cols-3">
        <Field label="From">
          <input type="date" className={inputCls} value={from} onChange={(e) => setFrom(e.target.value)} required />
        </Field>
        <Field label="To">
          <input type="date" className={inputCls} value={to} onChange={(e) => setTo(e.target.value)} required />
        </Field>
        <Field label="Reason">
          <input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Optional" />
        </Field>
        <div className="sm:col-span-3">
          <button type="submit" className={btnCls} disabled={busy}>Request leave</button>
        </div>
      </form>
      <ErrorBox error={error} />
      {notice && (
        <p className="mt-3 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300">
          {notice}
        </p>
      )}
      <div className="mt-4">
        {leaves.length === 0 ? (
          <EmptyNote>You have not requested any leave yet.</EmptyNote>
        ) : (
          <ul className="divide-y divide-line text-sm">
            {leaves.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>
                  {l.from_date} → {l.to_date}
                  {l.reason ? <span className="text-muted"> · {l.reason}</span> : ""}
                  {l.decider_name && l.status !== "pending"
                    ? <span className="text-muted"> · decided by {l.decider_name}</span>
                    : ""}
                </span>
                <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${l.status === "approved" ? "bg-emerald-500/15 text-emerald-300" : l.status === "rejected" ? "bg-red-500/15 text-red-300" : "bg-amber-500/15 text-amber-300"}`}>
                  {l.status}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

/* ------------------------- avatar (Asan) --------------------------- */

/** Per-user switches for the AI Avatar — the same localStorage prefs
 *  the corner companion reads (lib/avatar-prefs.ts), so a change here
 *  applies to the corner immediately, and the avatar's own ⚙ menu
 *  reflects back here. Device-local by design (each till/phone can
 *  differ), and per user: the next staffer on this device gets their
 *  own choice. */
function AvatarCard({
  businessType,
}: {
  businessType?: string | null;
}) {
  // Retail tenants never see restaurant lifecycle examples
  // (online orders, bill requests) — audit fix Dec 6, 2026.
  // Unknown business type (counter /api/me not answered yet) also
  // gets the retail examples: only an EXPLICIT restaurant tenant
  // sees restaurant wording (owner Dec 18, 2026 sweep).
  const retail =
    businessType !== "restaurant" && businessType !== "desi_restaurant";
  const [userId, setUserId] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<AvatarPrefs>(defaultAvatarPrefs);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  // Same persistence race as the corner companion: a switch flipped
  // before /api/me resolves must be flushed on the first sync, not
  // loaded over by the stored prefs.
  const prefsDirtyRef = useRef(false);
  const prefsSyncedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled) return;
        const id = typeof d?.user?.id === "string" ? d.user.id : null;
        if (id) setUserId(id);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!userId) return;
    const sync = () => {
      if (!prefsSyncedRef.current) {
        prefsSyncedRef.current = true;
        if (prefsDirtyRef.current) {
          prefsDirtyRef.current = false;
          saveAvatarPrefs(userId, prefsRef.current);
          return;
        }
      }
      setPrefs(loadAvatarPrefs(userId));
    };
    sync();
    window.addEventListener(AVATAR_PREFS_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(AVATAR_PREFS_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, [userId]);

  function save(next: AvatarPrefs) {
    prefsDirtyRef.current = true;
    setPrefs(next);
    if (userId) saveAvatarPrefs(userId, next);
  }

  return (
    <Card title={`AI Avatar — ${AVATAR_NAME}`}>
      <p className="text-sm text-muted">
        {AVATAR_NAME} lives in the bottom corner: it announces
        important events out loud{" "}
        {retail
          ? "(a bill being paid, a low stock warning, a staff leave request)"
          : "(an order being paid, a new online order, a bill request)"}
        , and tapping it opens the AI Assistant
        — your guide to the whole POS. It guides and answers only;
        it never changes anything. These settings are yours only, on
        this device.
      </p>
      <div className="mt-4 space-y-1">
        <div className="flex items-center gap-3 rounded-xl bg-raised/50 px-3 py-2.5">
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-ink">
              Show avatar
            </span>
            <span className="block text-xs text-faint">
              When off, only a small 🤖 pill remains — tap it to bring
              Asan back.
            </span>
          </span>
          <PrefSwitch
            on={!prefs.hidden}
            onClick={() => save({ ...prefs, hidden: !prefs.hidden })}
            label="Show avatar"
          />
        </div>
        <div className="flex items-center gap-3 px-3 py-2.5">
          <span aria-hidden="true" className="text-base">🔊</span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-ink">
              Voice announcements
            </span>
            <span className="block text-xs text-faint">
              Asan speaks important alerts out loud, and reads chat
              replies too. On by default.
            </span>
          </span>
          <PrefSwitch
            on={prefs.voice}
            onClick={() => save({ ...prefs, voice: !prefs.voice })}
            label="Voice announcements"
          />
        </div>
        <div className="flex items-center gap-3 px-3 py-2.5">
          <span aria-hidden="true" className="text-base">🗣</span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-ink">
              Announcement language
            </span>
            <span className="block text-xs text-faint">
              The language of the spoken announcements only — chat
              answers always reply in the language you write in.
            </span>
          </span>
          <span
            role="group"
            aria-label="Announcement language"
            className="flex shrink-0 overflow-hidden rounded-full border border-line"
          >
            {(["en"] as const).map((l) => (
              <button
                key={l}
                type="button"
                aria-pressed={prefs.announceLang === l}
                onClick={() => save({ ...prefs, announceLang: l })}
                className={`px-3 py-1.5 text-xs font-bold transition ${
                  prefs.announceLang === l
                    ? "bg-emerald-500 text-white"
                    : "bg-raised text-faint hover:text-ink"
                }`}
              >
                {"English"}
              </button>
            ))}
          </span>
        </div>
        <div className="flex items-center gap-3 px-3 py-2.5">
          <span aria-hidden="true" className="text-base">📐</span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-ink">
              Large size
            </span>
            <span className="block text-xs text-faint">
              Off = small avatar. On phones it shrinks by itself.
            </span>
          </span>
          <PrefSwitch
            on={prefs.size === "normal"}
            onClick={() =>
              save({
                ...prefs,
                size: prefs.size === "normal" ? "small" : "normal",
              })
            }
            label="Large avatar size"
          />
        </div>
        <div className="flex items-center gap-3 px-3 py-2.5">
          <span aria-hidden="true" className="text-base">🧑</span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-ink">
              Avatar style
            </span>
            <span className="block text-xs text-faint">
              3D appears only when the chat opens — the corner Asan
              always stays 2D so the till never slows down. On a weak
              device it falls back to 2D by itself.
            </span>
          </span>
          <span
            role="group"
            aria-label="Avatar style"
            className="flex shrink-0 overflow-hidden rounded-lg border border-line"
          >
            {(["2d", "3d"] as const).map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={prefs.style === s}
                onClick={() => save({ ...prefs, style: s })}
                className={`px-3 py-1.5 text-xs font-bold uppercase transition ${
                  prefs.style === s
                    ? "bg-emerald-500 text-white"
                    : "bg-raised text-faint hover:text-ink"
                }`}
              >
                {s}
              </button>
            ))}
          </span>
        </div>
      </div>
    </Card>
  );
}

/* --------------------- notification preferences --------------------- */

function PrefSwitch({
  on,
  onClick,
  label,
}: {
  on: boolean;
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={onClick}
      className={`relative h-6 w-11 shrink-0 rounded-full transition ${
        on ? "bg-emerald-500" : "bg-line2"
      }`}
    >
      <span
        className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${
          on ? "left-[22px]" : "left-0.5"
        }`}
      />
    </button>
  );
}

/** Per-user notification prefs: master sound mute + a toast/sound
 *  switch per kind. The bell history itself is always recorded —
 *  these switches govern only the popup and the sound. Saves on
 *  every change (PUT /api/notifications/prefs). */
function NotificationsCard({
  businessType,
}: {
  businessType?: string | null;
}) {
  // Retail-family tenants only ever receive the retail-relevant
  // kinds — the restaurant kinds (kitchen tickets, online orders,
  // section demands…) never render here (audit fix, Dec 6, 2026).
  // Saved prefs for hidden kinds are preserved: every save spreads
  // the full prefs.kinds object, so filtering the LIST never wipes
  // a stored switch.
  const kinds = notificationKindsForBusinessType(businessType);
  const retail =
    businessType !== "restaurant" && businessType !== "desi_restaurant";
  const [prefs, setPrefs] = useState<NotificationPrefs | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/notifications/prefs")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d) setPrefs(mergePrefs(d.prefs));
      })
      .catch(() => {
        if (!cancelled) setError("Could not load notification settings");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function save(next: NotificationPrefs) {
    const prev = prefs;
    setPrefs(next);
    setError(null);
    try {
      const res = await fetch("/api/notifications/prefs", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(next),
      });
      if (!res.ok) throw new Error("save failed");
      setSavedAt(Date.now());
    } catch {
      setPrefs(prev);
      setError("Could not save — please try again");
    }
  }

  function toggleKind(kind: NotificationKind, field: "toast" | "sound") {
    if (!prefs) return;
    const current = prefs.kinds[kind] ?? { toast: true, sound: true };
    void save({
      ...prefs,
      kinds: { ...prefs.kinds, [kind]: { ...current, [field]: !current[field] } },
    });
  }

  return (
    <Card title="Notifications">
      <p className="text-sm text-muted">
        The bell in the top bar keeps a history of everything below —
        it is always recorded. These switches only control the popup
        and the sound when something happens.{" "}
        {retail
          ? "Spoken announcements for major alerts are Voice alerts, managed with the assistant — separately from these sound switches."
          : "Spoken announcements for major alerts (orders paid, new online orders, bill requests) are Voice alerts, managed with the assistant — separately from these sound switches."}
      </p>
      {!prefs ? (
        <p className="mt-4 text-sm text-muted">
          {error ?? "Loading…"}
        </p>
      ) : (
        <div className="mt-4 space-y-1">
          <div className="flex items-center gap-3 rounded-xl bg-raised/50 px-3 py-2.5">
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold text-ink">
                All notification sounds
              </span>
              <span className="block text-xs text-faint">
                The master mute — the same switch as the bell in the top bar.
              </span>
            </span>
            <PrefSwitch
              on={!prefs.muted}
              onClick={() => void save({ ...prefs, muted: !prefs.muted })}
              label="All notification sounds"
            />
          </div>
          <div className="flex items-center gap-3 rounded-xl bg-raised/50 px-3 py-2.5">
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold text-ink">
                Test sound
              </span>
              <span className="block text-xs text-faint">
                Hear the alert sound on this device. Sound starts after
                your first tap anywhere in the app, and resumes whenever
                you come back to the tab.
              </span>
            </span>
            <button
              type="button"
              onClick={() => playTestSound()}
              className="shrink-0 rounded-full border border-line px-3.5 py-1.5 text-xs font-semibold text-sky-300 transition hover:border-sky-400/40 hover:text-sky-200"
            >
              Play test sound
            </button>
          </div>
          {kinds.map((kind) => {
            const meta = NOTIFICATION_KIND_META[kind];
            const kp = prefs.kinds[kind] ?? { toast: true, sound: true };
            return (
              <div
                key={kind}
                className="flex items-center gap-3 px-3 py-2.5"
              >
                <span aria-hidden="true" className="text-base">
                  {meta.icon}
                </span>
                <span className="min-w-0 flex-1 text-sm font-medium text-ink">
                  {meta.label}
                </span>
                <span className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-faint">
                  Popup
                  <PrefSwitch
                    on={kp.toast}
                    onClick={() => toggleKind(kind, "toast")}
                    label={`${meta.label} — popup`}
                  />
                </span>
                <span className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-faint">
                  Sound
                  <PrefSwitch
                    on={kp.sound}
                    onClick={() => toggleKind(kind, "sound")}
                    label={`${meta.label} — sound`}
                  />
                </span>
              </div>
            );
          })}
          <ErrorBox error={error} />
          {savedAt && !error && (
            <p className="px-3 pt-1 text-xs text-emerald-300">Saved ✓</p>
          )}
        </div>
      )}
    </Card>
  );
}
