"use client";

import ErrorRecovery from "./ErrorRecovery";

// Root layout error (owner Dec 17 + Dec 22, 2026): even here the
// user is never stuck — plain English with Back, Go to Till and
// Try again, never a full-screen error with no way out.
export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body style={{ margin: 0 }}>
        <ErrorRecovery
          title="This screen could not open"
          message="Something went wrong opening this screen. Your shop data is safe. Go back, open the Till, or try this screen again."
          onRetry={() => reset()}
        />
      </body>
    </html>
  );
}
