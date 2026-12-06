// Sound gate — the anti-spam half of the notification sound pass
// (Oct 2026). PURE (no DOM, no DB) so the bell client
// (components/alerts.tsx) and the unit tests share one definition.
//
// Why it exists: a rush hour (or an offline device syncing a pile of
// sales at once) can fan out many notification rows in a second.
// The bell RECORDS every row — that never changes — but the speakers
// must not turn into a slot machine. The gate therefore decides only
// whether a sound PLAYS, never whether a row exists:
//
//   * per-kind window — the same kind may ring at most once per
//     `perKindWindowMs` (default 2 s); repeats inside the window
//     collapse into the ring already heard.
//   * global spacing — two different kinds may not ring closer than
//     `globalMinIntervalMs` (default 1 s) apart; the later one is
//     collapsed (its row still lands in the bell).
//   * burst cap — at most `burstMax` rings inside any rolling
//     `burstWindowMs` (default 6 per 10 s), however the kinds mix.
//
// A collapsed play is still logged by the caller (result
// "collapsed"), so staging probes can tell "the gate ate it" apart
// from "the browser never unlocked".

export interface SoundGateOptions {
  perKindWindowMs?: number;
  globalMinIntervalMs?: number;
  burstMax?: number;
  burstWindowMs?: number;
}

export interface SoundGate {
  /** True when a sound of `kind` may play at `nowMs`; a true answer
   *  is recorded, so the next call sees this ring in its windows. */
  shouldPlay(kind: string, nowMs: number): boolean;
  /** Forget every recorded ring (tests / a fresh session). */
  reset(): void;
}

export function createSoundGate(opts: SoundGateOptions = {}): SoundGate {
  const perKindWindowMs = opts.perKindWindowMs ?? 2_000;
  const globalMinIntervalMs = opts.globalMinIntervalMs ?? 1_000;
  const burstMax = opts.burstMax ?? 6;
  const burstWindowMs = opts.burstWindowMs ?? 10_000;

  const lastByKind = new Map<string, number>();
  let lastAnyAt = Number.NEGATIVE_INFINITY;
  let ringTimes: number[] = [];

  return {
    shouldPlay(kind: string, nowMs: number): boolean {
      const lastKind = lastByKind.get(kind);
      if (lastKind !== undefined && nowMs - lastKind < perKindWindowMs) {
        return false;
      }
      if (nowMs - lastAnyAt < globalMinIntervalMs) {
        return false;
      }
      ringTimes = ringTimes.filter((t) => nowMs - t < burstWindowMs);
      if (ringTimes.length >= burstMax) {
        return false;
      }
      lastByKind.set(kind, nowMs);
      lastAnyAt = nowMs;
      ringTimes.push(nowMs);
      return true;
    },
    reset(): void {
      lastByKind.clear();
      lastAnyAt = Number.NEGATIVE_INFINITY;
      ringTimes = [];
    },
  };
}
