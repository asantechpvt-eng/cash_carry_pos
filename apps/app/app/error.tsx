"use client";

import { useEffect } from "react";
import ErrorRecovery from "./ErrorRecovery";

// Error boundary (owner Dec 17 + Dec 22, 2026): a screen must
// never get stuck. A chunk error after an update reloads once;
// any other error retries itself once, then stops and waits on
// the recovery screen with Back / Go to Till / Try again — it
// never loops on a full-screen error with no way out. The retry
// count lives in sessionStorage because reset() remounts this
// boundary, so a ref alone would forget and loop forever.
const RETRY_KEY = "retail.errorAutoRetries";

function autoRetriesLeft(): boolean {
  try {
    const now = Date.now();
    const raw = window.sessionStorage.getItem(RETRY_KEY);
    const saved = raw ? (JSON.parse(raw) as { count: number; at: number }) : null;
    const count = saved && now - saved.at < 30000 ? saved.count : 0;
    if (count >= 2) return false;
    window.sessionStorage.setItem(
      RETRY_KEY,
      JSON.stringify({ count: count + 1, at: now }),
    );
    return true;
  } catch {
    return false;
  }
}

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    const chunkError = /chunk|loading css|failed to fetch dynamically/i.test(
      String(error?.message || ""),
    );
    if (!autoRetriesLeft()) return;
    const timer = setTimeout(() => {
      if (chunkError) {
        window.location.reload();
      } else {
        reset();
      }
    }, 2500);
    return () => clearTimeout(timer);
  }, [error, reset]);

  return (
    <ErrorRecovery
      title="This screen could not open"
      message="Something went wrong opening this screen. Your shop data is safe. Go back, open the Till, or try this screen again."
      onRetry={() => reset()}
    />
  );
}
