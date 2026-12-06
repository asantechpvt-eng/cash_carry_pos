"use client";

// Browser side of the realtime doorbell. Screens subscribe to their
// TENANT room only and refetch authoritative state over REST on any
// event; a 30 s poll runs alongside as the safety net (Blueprint §5).

import { useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";

export function realtimeUrl(): string {
  const fromEnv = process.env.NEXT_PUBLIC_REALTIME_URL;
  if (fromEnv) return fromEnv;
  if (typeof window === "undefined") return "http://localhost:4000";
  const { protocol, hostname } = window.location;
  if (hostname === "localhost" || /^\d+\./.test(hostname)) {
    return "http://localhost:4000";
  }
  const parts = hostname.split(".");
  parts[0] = "realtime"; // app./staging. -> realtime.
  return `${protocol}//${parts.join(".")}`;
}

export function useTenantSocket(
  tenantId: string | null,
  onEvent: (event: string, payload: Record<string, unknown>) => void,
): boolean {
  const [connected, setConnected] = useState(false);
  const handler = useRef(onEvent);
  handler.current = onEvent;

  useEffect(() => {
    if (!tenantId) return;
    const socket: Socket = io(realtimeUrl(), {
      query: { tenantId },
      transports: ["websocket", "polling"],
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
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
