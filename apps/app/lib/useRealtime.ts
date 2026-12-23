"use client";

// Browser side of the realtime doorbell. Screens subscribe to their
// TENANT room only and refetch authoritative state over REST on any
// event; a 30 s poll runs alongside as the safety net (Blueprint §5).

import { useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";

/** (speed Dec 18) The offline POS has NO realtime server: the
 *  socket used to retry forever against localhost:4000 / a LAN
 *  address on every screen, burning CPU and console errors on
 *  the counter PCs. The bell's poll is the arrival path offline,
 *  exactly as it already is the safety net live. An explicitly
 *  configured NEXT_PUBLIC_REALTIME_URL is still honoured on a
 *  LAN/localhost host (someone set it on purpose), but the
 *  offline build flag always wins. */
export function realtimeDisabled(): boolean {
  if (process.env.NEXT_PUBLIC_OFFLINE_POS === "1") return true;
  if (typeof window === "undefined") return false;
  if (process.env.NEXT_PUBLIC_REALTIME_URL) return false;
  const hostname = window.location.hostname;
  return (
    hostname === "localhost" ||
    hostname.endsWith(".local") ||
    /^\d+\.\d+\.\d+\.\d+$/.test(hostname) ||
    hostname.includes(":") // IPv6 literal
  );
}

/** Map an app hostname to its realtime hostname. The deployed
 *  convention is a SIBLING host: cashcarry.asanaipos.com ->
 *  cashcarry-realtime.asanaipos.com (likewise demo-retail ->
 *  demo-retail-realtime, kkr -> kkr-realtime). The old mapping
 *  REPLACED the first label, producing "realtime.asanaipos.com"
 *  — a host that does not exist. Every live screen's socket then
 *  retried the dead host forever (1s -> 30s backoff, polling +
 *  websocket), the page's network never went idle and the OS
 *  busy cursor spun next to the mouse non-stop (owner Dec 23,
 *  2026: still on v1.1.138 after the polling fixes, because this
 *  loop was never the polls). Verified live: the sibling host
 *  answers the socket.io handshake, the replaced-label host
 *  refuses the connection outright. */
export function realtimeHostFor(hostname: string): string {
  const parts = hostname.split(".");
  if (parts.length < 2) return `${hostname}:4000`;
  parts[0] = `${parts[0]}-realtime`;
  return parts.join(".");
}

export function realtimeUrl(): string {
  const fromEnv = process.env.NEXT_PUBLIC_REALTIME_URL;
  if (fromEnv) return fromEnv;
  if (typeof window === "undefined") return "http://localhost:4000";
  const { protocol, hostname } = window.location;
  if (hostname === "localhost" || /^\d+\./.test(hostname)) {
    return "http://localhost:4000";
  }
  return `${protocol}//${realtimeHostFor(hostname)}`;
}

export function useTenantSocket(
  tenantId: string | null,
  onEvent: (event: string, payload: Record<string, unknown>) => void,
): boolean {
  const [connected, setConnected] = useState(false);
  const handler = useRef(onEvent);
  handler.current = onEvent;

  useEffect(() => {
    if (!tenantId || realtimeDisabled()) return;
    const socket: Socket = io(realtimeUrl(), {
      query: { tenantId },
      // WebSocket first; polling stays only as the fallback for a
      // network that blocks WebSocket outright (it costs nothing
      // while the socket connects, and the poll safety net covers
      // the rest either way).
      transports: ["websocket", "polling"],
      reconnectionDelay: 1000,
      // (speed Dec 18) 5s -> 30s cap: a realtime restart used to
      // make every open screen reconnect-storm the server.
      reconnectionDelayMax: 30_000,
      // (mouse busy Dec 23) Bounded retries: a realtime host that
      // is down, blocked or misnamed must NOT retry forever — the
      // endless reconnect kept every screen's network busy and
      // the OS busy cursor spinning beside the mouse. Twelve
      // attempts span ~3 minutes (a server restart is seconds);
      // after that the socket stops and the NotificationCenter
      // REST poll remains the arrival path, exactly as it already
      // is the safety net everywhere else.
      reconnectionAttempts: 12,
      timeout: 10_000,
    });
    socket.on("connect", () => setConnected(true));
    socket.on("disconnect", () => setConnected(false));
    socket.onAny((event: string, payload: Record<string, unknown>) =>
      handler.current(event, payload ?? {}),
    );
    return () => {
      socket.disconnect();
    };
  }, [tenantId]);

  return connected;
}

/** The signed-in tenant id (for the socket room), from /api/me. */
export async function fetchTenantId(): Promise<string | null> {
  try {
    const res = await fetch("/api/me");
    if (!res.ok) return null;
    const data = (await res.json()) as { tenant?: { id?: string } };
    return data.tenant?.id ?? null;
  } catch {
    return null;
  }
}

/** Tenant id + the signed-in user's own id. Order alerts (Phase 3)
 *  compare an event's actorUserId against the user id so a person is
 *  never alerted about their own action. */
export async function fetchMyIds(): Promise<{
  tenantId: string | null;
  userId: string | null;
}> {
  try {
    const res = await fetch("/api/me");
    if (!res.ok) return { tenantId: null, userId: null };
    const data = (await res.json()) as {
      tenant?: { id?: string };
      user?: { id?: string };
    };
    return {
      tenantId: data.tenant?.id ?? null,
      userId: data.user?.id ?? null,
    };
  } catch {
    return { tenantId: null, userId: null };
  }
}
