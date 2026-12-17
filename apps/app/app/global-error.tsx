"use client";

import { useEffect } from "react";

// Root layout error par bhi Reload screen par atakna nahi —
// khud dobara khulegi (owner Dec 17, 2026).
export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    const timer = setTimeout(() => reset(), 2500);
    return () => clearTimeout(timer);
  }, [reset]);

  return (
    <html lang="en">
      <body
        style={{
          minHeight: "100vh",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 10,
          background: "#2b0a0a",
          color: "#fff",
          fontFamily: "Segoe UI, Arial, sans-serif",
          textAlign: "center",
          margin: 0,
          padding: 24,
        }}
      >
        <h1 style={{ margin: 0, fontSize: 26, fontWeight: 900 }}>
          Alkareem Cash and Carry
        </h1>
        <p style={{ margin: 0, opacity: 0.85, fontSize: 16 }}>
          Opening again automatically. Your shop data is safe.
        </p>
        <button
          type="button"
          onClick={() => reset()}
          style={{
            marginTop: 8,
            background: "#c9a227",
            color: "#2b0a0a",
            border: 0,
            borderRadius: 10,
            padding: "10px 22px",
            fontWeight: 800,
            fontSize: 15,
            cursor: "pointer",
          }}
        >
          Open now
        </button>
      </body>
    </html>
  );
}
