"use client";

// Error recovery screen (owner Dec 22, 2026: a counter screen
// got stuck with no back option). Every error or missing page
// lands here instead of a stuck full-screen error: plain English,
// Back, Go to Till, and Try again where retrying makes sense.
// Your shop data is never touched by this screen.
import type { CSSProperties } from "react";
import { demoShopName } from "@/lib/demo-mode";

export default function ErrorRecovery({
  title,
  message,
  onRetry,
}: {
  title: string;
  message: string;
  onRetry?: () => void;
}) {
  const btnBase: CSSProperties = {
    borderRadius: 10,
    padding: "11px 22px",
    fontWeight: 800,
    fontSize: 15,
    cursor: "pointer",
    textDecoration: "none",
    display: "inline-block",
  };
  return (
    <main
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "#f4f1ea",
        color: "#1a1a1a",
        fontFamily: "Segoe UI, Arial, sans-serif",
        padding: 24,
      }}
    >
      <div
        role="alert"
        style={{
          maxWidth: 460,
          width: "100%",
          background: "#ffffff",
          borderRadius: 18,
          padding: 28,
          boxShadow: "0 14px 44px rgba(0,0,0,0.14)",
          textAlign: "center",
        }}
      >
        <p
          style={{
            margin: "0 0 6px",
            fontSize: 13,
            fontWeight: 800,
            letterSpacing: 1.2,
            textTransform: "uppercase",
            color: "#8a6d1f",
          }}
        >
          {demoShopName("Alkareem Cash and Carry")}
        </p>
        <h1 style={{ margin: "0 0 10px", fontSize: 24, fontWeight: 900 }}>
          {title}
        </h1>
        <p style={{ margin: 0, fontSize: 16, lineHeight: 1.55 }}>{message}</p>
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 10,
            justifyContent: "center",
            marginTop: 22,
          }}
        >
          <button
            type="button"
            onClick={() => window.history.back()}
            style={{ ...btnBase, background: "#1a1a1a", color: "#ffffff", border: 0 }}
          >
            Back
          </button>
          <a
            href="/retail/counter"
            style={{ ...btnBase, background: "#c9a227", color: "#1a1a1a" }}
          >
            Go to Till
          </a>
          {onRetry ? (
            <button
              type="button"
              onClick={onRetry}
              style={{
                ...btnBase,
                background: "#e8e8e8",
                color: "#1a1a1a",
                border: 0,
              }}
            >
              Try again
            </button>
          ) : null}
        </div>
      </div>
    </main>
  );
}
