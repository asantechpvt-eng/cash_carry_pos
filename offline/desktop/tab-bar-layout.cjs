// Collapsible desktop tab bar — layout math + the two chrome
// pages (the slim handle and the full tab bar). Pure module,
// unit-tested (tab-bar-layout.test.cjs); main.cjs owns the
// Electron views and calls computeTabLayout on every resize
// and every expand/collapse.
//
// Why collapsible (owner Dec 31, 2026): the first tab bar was a
// permanent 40px WebContentsView strip across the top of the
// window. Electron 33 never exposes the BrowserWindow's OWN
// WebContentsView through win.contentView.children (proven by
// a live probe on electron 33.2.1: children holds only views
// added by hand), so the window's own page — the Server tab on
// the main computer, the Counter tab on a counter — could not
// be pushed down, and the strip sat ON TOP of the page: the
// sidebar brand header was half buried under it on every
// screen, login included. Extra tabs (real views) were offset
// correctly; the primary tab never was.
//
// The design the owner ordered instead:
// - DEFAULT = collapsed: only a slim handle pill floats at the
//   top-centre of the window (168x20). The page and every tab
//   view get the FULL window height; the sidebar brand header
//   and every screen's header stay completely visible. The
//   pill sits at the top-centre, away from the left sidebar
//   header and the right window controls.
// - EXPANDED (hover or click on the pill, or the bar's own
//   hover): the full tab bar (44px) appears and every tab VIEW
//   moves down by the bar height — a view is never under the
//   bar. The window's own page cannot be moved (above), so the
//   bar is a transient tool over it: it collapses the moment a
//   tab is picked or a new tab opens, when the pointer leaves
//   it (short grace), or when its hide button is pressed. The
//   resting state — the state the shop works in all day — is
//   always the collapsed one with the header fully visible.

const BAR_HEIGHT = 44;
const HANDLE_WIDTH = 168;
const HANDLE_HEIGHT = 20;

/**
 * Bounds for one window state.
 * @param {{width:number, height:number, expanded:boolean}} input
 * @returns {{bar:object|null, handle:object|null, area:object}}
 *   bar    — full tab bar bounds, or null while collapsed.
 *   handle — slim pill bounds, or null while expanded.
 *   area   — bounds every tab view gets: the whole window
 *            while collapsed, below the bar while expanded.
 */
function computeTabLayout({ width, height, expanded } = {}) {
  const w = Math.max(0, Math.floor(Number(width) || 0));
  const h = Math.max(0, Math.floor(Number(height) || 0));
  if (expanded) {
    const barH = Math.min(BAR_HEIGHT, h);
    return {
      bar: { x: 0, y: 0, width: w, height: barH },
      handle: null,
      area: { x: 0, y: barH, width: w, height: Math.max(0, h - barH) },
    };
  }
  const handleW = Math.min(HANDLE_WIDTH, w);
  return {
    bar: null,
    handle: {
      x: Math.max(0, Math.floor((w - handleW) / 2)),
      y: 0,
      width: handleW,
      height: Math.min(HANDLE_HEIGHT, h),
    },
    area: { x: 0, y: 0, width: w, height: h },
  };
}

/** The full tab bar page (shown only while expanded). */
function tabBarHtml() {
  return "data:text/html;charset=utf-8," + encodeURIComponent(`<!doctype html>
<html><head><meta charset="utf-8"><style>
  *{box-sizing:border-box}
  body{font-family:"Segoe UI",Arial,sans-serif;background:#2b0a0a;color:#fff;margin:0;
    height:100vh;display:flex;align-items:center;gap:6px;padding:0 8px;overflow:hidden;
    -webkit-user-select:none;user-select:none}
  #tabs{display:flex;align-items:center;gap:6px;overflow:hidden;flex:1}
  .tab{display:flex;align-items:center;gap:8px;background:rgba(255,255,255,.08);color:#e8dcc8;
    border:1px solid rgba(255,255,255,.14);border-radius:9px;padding:6px 8px 6px 12px;
    font-size:13px;cursor:pointer;max-width:220px;white-space:nowrap}
  .tab.active{background:#f5b301;color:#3d0f0f;font-weight:700;border-color:#f5b301}
  .tab .x{font-size:15px;line-height:1;padding:2px 5px;border-radius:6px;opacity:.75}
  .tab .x:hover{opacity:1;background:rgba(0,0,0,.18)}
  #newtab{flex:none;width:30px;height:30px;border-radius:9px;border:1px solid rgba(255,255,255,.25);
    background:rgba(255,255,255,.08);color:#fff;font-size:18px;line-height:1;cursor:pointer}
  #newtab:hover{background:#f5b301;color:#3d0f0f;border-color:#f5b301}
  #hidebar{flex:none;height:30px;padding:0 10px;border-radius:9px;border:1px solid rgba(255,255,255,.25);
    background:rgba(255,255,255,.08);color:#fff;font-size:12px;line-height:1;cursor:pointer}
  #hidebar:hover{background:#f5b301;color:#3d0f0f;border-color:#f5b301}
</style></head><body>
  <div id="tabs"></div>
  <button id="newtab" title="Open a new tab">+</button>
  <button id="hidebar" title="Hide the tab bar">&#9650; Hide</button>
<script>
  var tabsEl = document.getElementById("tabs");
  function render(state) {
    tabsEl.innerHTML = "";
    (state.tabs || []).forEach(function (t) {
      var b = document.createElement("button");
      b.className = "tab" + (t.active ? " active" : "");
      var label = document.createElement("span");
      label.textContent = t.label;
      var x = document.createElement("span");
      x.className = "x";
      x.textContent = "\\u00d7";
      x.title = "Close tab";
      x.addEventListener("click", function (ev) {
        ev.stopPropagation();
        window.offlineTabs.closeTab(t.id);
      });
      b.appendChild(label);
      b.appendChild(x);
      b.addEventListener("click", function () { window.offlineTabs.switchTab(t.id); });
      tabsEl.appendChild(b);
    });
  }
  window.offlineTabs.onState(render);
  document.getElementById("newtab").addEventListener("click", function () {
    window.offlineTabs.newTab();
  });
  document.getElementById("hidebar").addEventListener("click", function () {
    window.offlineTabs.collapseTabs();
  });
  // Auto-hide: when the pointer leaves the bar, give a short
  // grace (moving between the bar and its own menus must not
  // flicker it shut), then collapse so the page header is
  // fully visible again. Coming back cancels the timer.
  var leaveTimer = null;
  document.addEventListener("mouseenter", function () {
    if (leaveTimer) { clearTimeout(leaveTimer); leaveTimer = null; }
    window.offlineTabs.barEnter();
  });
  document.addEventListener("mouseleave", function () {
    if (leaveTimer) clearTimeout(leaveTimer);
    leaveTimer = setTimeout(function () { window.offlineTabs.collapseTabs(); }, 450);
  });
</script>
</body></html>`);
}

/** The slim collapsed handle page: a small centred pill with
 *  the active tab's label and a chevron. Hover or click opens
 *  the full tab bar. */
function tabHandleHtml() {
  return "data:text/html;charset=utf-8," + encodeURIComponent(`<!doctype html>
<html><head><meta charset="utf-8"><style>
  *{box-sizing:border-box}
  body{font-family:"Segoe UI",Arial,sans-serif;margin:0;height:100vh;background:transparent;
    display:flex;align-items:flex-start;justify-content:center;overflow:hidden;
    -webkit-user-select:none;user-select:none}
  #pill{display:flex;align-items:center;gap:6px;height:20px;max-width:168px;padding:0 10px;
    background:rgba(43,10,10,.92);color:#e8dcc8;border:1px solid rgba(245,179,1,.55);
    border-top:none;border-radius:0 0 10px 10px;font-size:11px;line-height:1;cursor:pointer;
    white-space:nowrap;box-shadow:0 2px 8px rgba(0,0,0,.35)}
  #pill:hover{background:#f5b301;color:#3d0f0f}
  #pill .chev{font-size:9px;opacity:.85}
  #pill .lbl{overflow:hidden;text-overflow:ellipsis}
</style></head><body>
  <div id="pill" title="Show tabs"><span class="lbl" id="lbl">Tabs</span><span class="chev">&#9660;</span></div>
<script>
  var lbl = document.getElementById("lbl");
  window.offlineTabs.onState(function (state) {
    var active = null;
    (state.tabs || []).forEach(function (t) { if (t.active) active = t; });
    var name = active ? active.label : "Tabs";
    var n = (state.tabs || []).length;
    lbl.textContent = n > 1 ? name + " \\u00b7 " + n + " tabs" : name;
  });
  var pill = document.getElementById("pill");
  pill.addEventListener("mouseenter", function () { window.offlineTabs.expandTabs(); });
  pill.addEventListener("click", function () { window.offlineTabs.expandTabs(); });
</script>
</body></html>`);
}

module.exports = {
  BAR_HEIGHT,
  HANDLE_WIDTH,
  HANDLE_HEIGHT,
  computeTabLayout,
  tabBarHtml,
  tabHandleHtml,
};
