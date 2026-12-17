"use client";

import { useEffect, useRef } from "react";

// Owner Dec 17, 2026: "This page couldn't load / server error /
// Reload" screen par app atak jati thi. Ye premium English screen
// khud dobara khulti hai — Reload dabana nahi padta. Chunk load
// error (update ke baad purana chunk) par ek dafa full reload,
// warna reset() se wahi page dobara.
export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const tried = useRef(0);

  useEffect(() => {
    const chunkError = /chunk|loading css|failed to fetch dynamically/i.test(
      String(error?.message || ""),
    );
    const timer = setTimeout(() => {
      tried.current += 1;
      if (chunkError && tried.current === 1) {
        window.location.reload();
      } else {
        reset();
      }
    }, 2500);
    return () => clearTimeout(timer);
  }, [error, reset]);

  return (
    <main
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
    </main>
  );
}
