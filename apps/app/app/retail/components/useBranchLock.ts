// Branch lock (owner order Dec 8, 2026 ~14:46 PKT): only the
// owner may switch branches. Every other role is bound to their
// own branch (Branch 1 when their user row has no branch). This
// hook resolves the signed-in user's lock once per page load so
// every branch picker can hide itself for staff and force the
// bound branch instead of a stored cross-branch selection. The
// server enforces the same lock on every API — this is display.
"use client";

import { useEffect, useState } from "react";
import {
  isBranchSwitchAllowed,
  resolveRetailBranchSelection,
  type BranchListRow,
} from "@/lib/retail-branch-selection";

export interface BranchLockState {
  ready: boolean;
  role: string | null;
  canSwitch: boolean;
  boundBranchId: string | null;
  boundBranchName: string | null;
  branches: BranchListRow[];
}

let cached: Promise<BranchLockState> | null = null;

async function loadBranchLock(): Promise<BranchLockState> {
  const fallback: BranchLockState = {
    ready: true, role: null, canSwitch: false,
    boundBranchId: null, boundBranchName: null, branches: [],
  };
  try {
    const [meRes, brRes, permRes] = await Promise.all([
      fetch("/api/me", { credentials: "same-origin" }),
      fetch("/api/branches", { credentials: "same-origin" }),
      fetch("/api/retail/roles/my-permissions", { credentials: "same-origin" }).catch(() => null),
    ]);
    if (!meRes.ok || !brRes.ok) return fallback;
    const me = (await meRes.json()) as {
      role?: string | null;
      user?: { branch_id?: string | null } | null;
    };
    const br = (await brRes.json()) as { branches?: BranchListRow[] };
    const branches = (br.branches ?? []).map((b) => ({ id: b.id, name: b.name }));
    const role = me.role ?? null;
    const permData = permRes?.ok ? await permRes.json().catch(() => null) : null;
    const permissions = Array.isArray(permData?.permissions)
      ? (permData.permissions as string[])
      : null;
    const canSwitch = isBranchSwitchAllowed(role, permissions);
    const boundBranchId = canSwitch
      ? null
      : resolveRetailBranchSelection({
          branches,
          userBranchId: me.user?.branch_id ?? null,
          role,
          stored: null,
          permissions,
        });
    return {
      ready: true,
      role,
      canSwitch,
      boundBranchId,
      boundBranchName:
        branches.find((b) => b.id === boundBranchId)?.name ?? null,
      branches,
    };
  } catch {
    return fallback;
  }
}

export function useBranchLock(): BranchLockState {
  const [state, setState] = useState<BranchLockState>({
    ready: false, role: null, canSwitch: false,
    boundBranchId: null, boundBranchName: null, branches: [],
  });
  useEffect(() => {
    let live = true;
    if (!cached) cached = loadBranchLock();
    cached.then((s) => { if (live) setState(s); });
    return () => { live = false; };
  }, []);
  return state;
}
