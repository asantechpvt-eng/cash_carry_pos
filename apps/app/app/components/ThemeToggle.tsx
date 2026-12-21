"use client";

// Sun/moon theme toggle for both shells' top bars. The icon swap is
// CSS-driven off html[data-theme] (globals.css .theme-icon-*), exactly
// like the sidebar collapse chevrons — so the button never flashes
// the wrong icon while React hydrates: in dark it shows the sun
// (tap → light), in light the moon (tap → dark). The flip itself is
// lib/theme.ts (attribute + localStorage; CSS does the rest).
import { IconMoon, IconSun } from "./icons";
import { toggleTheme } from "@/lib/theme";

export default function ThemeToggle({
  storageKey,
}: {
  /** Retail per-user preference key; absent = per-browser. */
  storageKey?: string;
} = {}) {
  return (
    <button
      type="button"
      data-theme-toggle
      onClick={() => toggleTheme(storageKey)}
      title="Switch light / dark theme"
      aria-label="Switch light or dark theme"
      className="flex h-10 w-10 items-center justify-center rounded-full border border-line bg-raised/70 text-muted shadow-sm transition brand-hover-border hover:text-ink max-[1100px]:h-11 max-[1100px]:w-11"
    >
      <IconSun className="theme-icon-sun h-[18px] w-[18px]" />
      <IconMoon className="theme-icon-moon h-[18px] w-[18px]" />
    </button>
  );
}
