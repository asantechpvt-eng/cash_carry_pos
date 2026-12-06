"use client";

// Modal — the ONLY safe way to render a fixed overlay in this app.
//
// Root cause it guards against (found Oct 2026, owner-reported on the
// Cheezenes till): the shells wrap every page in a `.rise` entrance
// div whose keyframes ended at `transform: translateY(0)` with
// `animation-fill-mode: both`. Any transform value other than `none`
// makes that element the containing block for ALL fixed-position
// descendants, so `fixed inset-0` modals were centred on the tall
// page box instead of the viewport — dialogs opened hundreds of px
// off-centre, sometimes entirely off-screen. The keyframe now ends
// at `transform: none`, AND every modal additionally renders through
// this portal to <body>, so no ancestor — present or future — can
// ever distort it again.
//
// While a Modal is mounted it also locks the background scroll:
// html/body overflow is hidden and the scroll position is restored
// verbatim on close, so the screen behind (e.g. the till grid) stays
// pixel-for-pixel where the user left it. The lock is ref-counted —
// stacked modals unlock only when the last one closes.
import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

let lockCount = 0;
let savedScrollY = 0;
let savedHtmlOverflow = "";
let savedBodyOverflow = "";

function lockScroll() {
  if (typeof window === "undefined") return;
  if (lockCount++ > 0) return;
  savedScrollY = window.scrollY;
  savedHtmlOverflow = document.documentElement.style.overflow;
  savedBodyOverflow = document.body.style.overflow;
  document.documentElement.style.overflow = "hidden";
  document.body.style.overflow = "hidden";
}

function unlockScroll() {
  if (typeof window === "undefined") return;
  if (--lockCount > 0) return;
  lockCount = 0;
  document.documentElement.style.overflow = savedHtmlOverflow;
  document.body.style.overflow = savedBodyOverflow;
  if (window.scrollY !== savedScrollY) window.scrollTo(0, savedScrollY);
}

export default function Modal({ children }: { children: ReactNode }) {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    lockScroll();
    return () => unlockScroll();
  }, []);

  if (!mounted) return null;
  return createPortal(children, document.body);
}
