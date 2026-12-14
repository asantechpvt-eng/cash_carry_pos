"use client";

// Settings collapse (owner Dec 14, 2026 ~22:30 PKT: "setting mn
// bht scroll krna pr raha h ... collapse wala idr b kro") — every
// System Configuration section starts CLOSED, header click opens
// it, a short summary line stays visible on the closed header.
// A ?section=<id> deep link (sidebar Find) opens that one section
// through this context; sections the owner opens by hand stay
// under their own control.

import {
  createContext,
  useContext,
  type ReactNode,
} from "react";
import { Card } from "../../components/ui";

export const SettingsOpenContext = createContext<{
  openId: string | null;
  setOpenId: (id: string | null) => void;
}>({ openId: null, setOpenId: () => {} });

export function SettingsCard({
  id,
  title,
  summary,
  children,
}: {
  /** Section id — the ?section= value / wrapper anchor suffix. */
  id: string;
  title: ReactNode;
  summary?: ReactNode;
  children: ReactNode;
}) {
  const { openId, setOpenId } = useContext(SettingsOpenContext);
  const deepLinked = openId === id;
  return (
    <Card
      title={title}
      summary={summary}
      collapsible
      defaultOpen={false}
      open={deepLinked ? true : undefined}
      onOpenChange={(open) => {
        if (deepLinked && !open) setOpenId(null);
      }}
    >
      {children}
    </Card>
  );
}
