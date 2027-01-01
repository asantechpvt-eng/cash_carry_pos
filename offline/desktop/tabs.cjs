// Desktop window tabs (owner Dec 31, 2026, Candela style): one
// main window, a tab bar on top, and every tab signed in on its
// own. Pure state machine here (unit-tested); main.cjs owns the
// Electron views.
//
// Rules:
// 1. Every tab gets its OWN Electron session partition,
//    persist:tab-<id>, so a login/logout in one tab never touches
//    another tab. Partitions are unique per tab id and stable:
//    the same tab id always maps to the same partition name.
// 2. The first tab is the computer's own tab: on the main/server
//    computer it is labelled "Server", on a counter "Counter".
//    It is the BrowserWindow itself; extra tabs are views.
// 3. Closing the Server tab is guarded: unconfirmed it only asks
//    (closing it disconnects every counter). Any other tab —
//    including the Counter tab — closes with no warning.
// 4. Switching tabs only changes which tab is active; no tab is
//    ever reloaded by a switch (callers keep every view alive).
// 5. Labels are POSITIONAL, always (owner Dec 31, 2026, later
//    order): the first tab is the role label ("Server" /
//    "Counter"), the second is "Tab 2", the third "Tab 3", and
//    so on. Closing a tab renumbers the rest by position at
//    once — the number can never climb (the old label used the
//    tab's internal id, so open/close cycles reached "Tab 5").
//    The signed-in user's name no longer labels a tab.
//    Tab ids stay unique internally (rule 1's partitions): a
//    new tab must never inherit a closed tab's login. Ids are
//    never shown anywhere.

const PRIMARY_TAB_ID = 1;

/** Electron session partition for a tab id: persist:tab-<id>. */
function partitionFor(tabId) {
  const id = Number(tabId);
  if (!Number.isInteger(id) || id <= 0) return null;
  return `persist:tab-${id}`;
}

/** Role label of the primary (first) tab. */
function primaryLabel(role) {
  return role === "main" ? "Server" : "Counter";
}

/** Fresh tab state for one window. Role: "main" | "counter". */
function createTabs({ role } = {}) {
  const cleanRole = role === "main" ? "main" : "counter";
  return {
    role: cleanRole,
    tabs: [{ id: PRIMARY_TAB_ID, primary: true, userName: null }],
    activeId: PRIMARY_TAB_ID,
    nextId: PRIMARY_TAB_ID + 1,
  };
}

/** Display label for one tab of `state`: positional (rule 5) —
 *  the tab's place in the bar, never its internal id. */
function tabLabel(state, tab) {
  if (!tab) return "";
  if (tab.primary) return primaryLabel(state.role);
  const index = state.tabs.findIndex((t) => t.id === tab.id);
  return index >= 1 ? `Tab ${index + 1}` : "Tab";
}

/** Snapshot the tab bar renders: [{ id, label, primary, active }]. */
function tabBarModel(state) {
  return state.tabs.map((tab) => ({
    id: tab.id,
    label: tabLabel(state, tab),
    primary: tab.primary === true,
    active: tab.id === state.activeId,
  }));
}

function findTab(state, tabId) {
  const id = Number(tabId);
  return state.tabs.find((tab) => tab.id === id) || null;
}

/** "+" button: append a tab and make it active. The caller loads
 *  the start page into the new tab's own partition. The id comes
 *  from nextId and is INTERNAL only (partition identity, rule
 *  1/5): it is never rendered — the label is the position. */
function addTab(state) {
  const tab = { id: state.nextId, primary: false, userName: null };
  state.nextId += 1;
  state.tabs.push(tab);
  state.activeId = tab.id;
  return tab;
}

/** Switch the active tab. Unknown id changes nothing (and the
 *  caller must not reload anything on a switch). */
function switchTab(state, tabId) {
  const tab = findTab(state, tabId);
  if (!tab) return false;
  state.activeId = tab.id;
  return true;
}

/** Record who is signed in inside a tab (null when signed out).
 *  Kept as state only — labels are positional now (rule 5), so
 *  the name never becomes the tab's label. */
function setTabUserName(state, tabId, userName) {
  const tab = findTab(state, tabId);
  if (!tab || tab.primary) return false;
  const name = typeof userName === "string" ? userName.trim() : "";
  tab.userName = name || null;
  return true;
}

/** Close request decision. Pure: never mutates on "confirm".
 *  Returns one of:
 *    { action: "none" }                       unknown tab id
 *    { action: "confirm", reason: "server" }  Server tab, not yet
 *                                             confirmed — caller
 *                                             must warn first
 *    { action: "close-window", tabId }        primary tab: it IS
 *                                             the window, so the
 *                                             caller closes the
 *                                             window (existing
 *                                             window-close flow)
 *    { action: "close", tabId, activeId }     extra tab removed;
 *                                             activeId is the tab
 *                                             to show now (the
 *                                             neighbour that was
 *                                             active before, or
 *                                             the previous tab) */
function requestCloseTab(state, tabId, { confirmed = false } = {}) {
  const tab = findTab(state, tabId);
  if (!tab) return { action: "none" };
  if (tab.primary) {
    if (state.role === "main" && !confirmed) {
      return { action: "confirm", reason: "server" };
    }
    return { action: "close-window", tabId: tab.id };
  }
  const index = state.tabs.indexOf(tab);
  state.tabs.splice(index, 1);
  if (state.activeId === tab.id) {
    const neighbour = state.tabs[index - 1] || state.tabs[index] || state.tabs[0];
    state.activeId = neighbour ? neighbour.id : PRIMARY_TAB_ID;
  }
  return { action: "close", tabId: tab.id, activeId: state.activeId };
}

/** True when closing this tab needs the disconnect warning:
 *  only the Server tab of the main computer. */
function closeNeedsWarning(state, tabId) {
  const tab = findTab(state, tabId);
  return !!tab && tab.primary === true && state.role === "main";
}

/** Which tab sessions the app releases when it QUITS, and which
 *  it keeps (owner Jan 1 2027, item 5). Quitting must never
 *  strand an account as "connected", so every tab's sign-in is
 *  released — EXCEPT the Server tab on the main computer: the
 *  Server ID's login is remembered on that machine (its session
 *  is the long 30-day one — see the login route), so the Server
 *  tab is found signed in when the software opens again. An
 *  explicit Logout inside the Server tab still ends it at once
 *  (the logout route clears that tab's own cookie) — quitting
 *  the app and logging out are different acts, and only the
 *  window's X (or Exit) ever closes the software. A counter
 *  keeps the plain rule: every tab releases at quit.
 *  Returns { release: number[], keep: number[] } of tab ids. */
function quitReleasePlan(state) {
  const ids = (state?.tabs ?? []).map((tab) => tab.id);
  if (state?.role === "main") {
    return {
      release: ids.filter((id) => id !== PRIMARY_TAB_ID),
      keep: ids.filter((id) => id === PRIMARY_TAB_ID),
    };
  }
  return { release: ids, keep: [] };
}

module.exports = {
  PRIMARY_TAB_ID,
  partitionFor,
  primaryLabel,
  createTabs,
  tabLabel,
  tabBarModel,
  findTab,
  addTab,
  switchTab,
  setTabUserName,
  requestCloseTab,
  closeNeedsWarning,
  quitReleasePlan,
};
