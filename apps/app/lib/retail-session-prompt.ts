// Session popup prompt rules (owner Dec 9: "ye br br ku araha
// h ... asy br br to ni ana chahye na"). The popup asks for the
// opening float ONCE: when today's session is not open yet and
// the cashier has not already dismissed it for this
// counter/branch/day. Session ON never pops up — the header
// pill is enough. "Later — continue punching" is remembered
// per counter/day (localStorage), so refresh, reconnect and
// tab switches never re-prompt. A new day is a new key, so the
// next morning prompts once again.

export type CashSessionPromptState = "not_open" | "open" | "closed" | null;

export function sessionPromptDismissedKey(
  businessDate: string,
  counterNo: number,
  // Branch is deliberately NOT part of the key: the counter's
  // branch resolves asynchronously after mount, so a
  // branch-scoped key changed under the cashier and the popup
  // repeated after "Later" (staging drive Dec 9). One prompt
  // per counter per day is the owner's rule.
  _branchId?: string | null | undefined,
): string {
  return `retail-session-prompt-dismissed:${businessDate}:${counterNo}`;
}

export function shouldAutoOpenSessionPrompt(input: {
  state: CashSessionPromptState;
  dismissed: boolean;
  promptedThisMount: boolean;
}): boolean {
  if (input.state !== "not_open") return false;
  if (input.dismissed) return false;
  if (input.promptedThisMount) return false;
  return true;
}

/** Tapping the header pill only opens the popup when there is
 * something to do (open / re-open). Session ON: no popup. */
export function shouldOpenSessionPopupFromPill(
  state: CashSessionPromptState,
): boolean {
  return state !== "open";
}
