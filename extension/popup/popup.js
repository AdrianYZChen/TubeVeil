// Toolbar popup: master switch, what's hidden on the current tab, options link.
"use strict";
(function () {
  const C = globalThis.TubeVeil.config;
  const REFRESH_MS = 1000;
  const YOUTUBE_URL = /^https:\/\/www\.youtube\.com\//;
  const SURFACE_NAMES = { home: "Home", upnext: "Up next", search: "Search results", subs: "Subscriptions & channels" };

  const $ = (id) => document.getElementById(id);
  const ui = {
    enabled: $("enabled"),
    counts: $("counts"),
    covered: $("covered"),
    removed: $("removed"),
    message: $("tab-message"),
    surface: $("surface"),
    searchNote: $("search-note"),
    summary: $("filters-summary"),
    openOptions: $("open-options"),
    reloadTab: $("reload-tab"),
  };

  let cfg = null;
  let tabToReload = null; // a YouTube tab without our content script

  function render() {
    if (!cfg) return;
    ui.enabled.checked = cfg.enabled;
    document.body.classList.toggle("is-off", !cfg.enabled);
    const active = cfg.filters.filter((f) => f.enabled).length;
    const total = cfg.filters.length;
    ui.summary.textContent =
      total === 0
        ? "No filters yet."
        : active + " of " + total + " filter" + (total === 1 ? "" : "s") + " active";
  }

  function showMessage(text) {
    ui.surface.textContent = "";
    ui.searchNote.hidden = true;
    ui.counts.hidden = true;
    ui.message.hidden = false;
    ui.message.textContent = text;
    ui.reloadTab.hidden = tabToReload === null;
  }

  async function refreshCounts() {
    tabToReload = null;
    if (cfg && !cfg.enabled) {
      showMessage("TubeVeil is off. Nothing is hidden.");
      return;
    }
    let tab;
    try {
      [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    } catch (_) {
      tab = null;
    }
    // tab.url is only visible for sites we have access to, i.e. YouTube.
    if (!tab || !tab.url || !YOUTUBE_URL.test(tab.url)) {
      showMessage("Open YouTube to see what's hidden.");
      return;
    }
    try {
      const n = await chrome.tabs.sendMessage(tab.id, { type: "tubeveil:counts" });
      if (!n) throw new Error("no answer");
      ui.surface.textContent = SURFACE_NAMES[n.surface] || "";
      if (n.surfaceOn === false) {
        showMessage("Filtering is off for " + SURFACE_NAMES[n.surface] + ". Turn it on in Options.");
        return;
      }
      ui.covered.textContent = String(n.covered);
      ui.removed.textContent = String(n.removed);
      ui.message.hidden = true;
      ui.reloadTab.hidden = true;
      ui.counts.hidden = false;
      showSearchNote(n.search);
    } catch (_) {
      // No content script: the tab was open before TubeVeil was installed or reloaded.
      // tabs.reload needs no permission.
      tabToReload = tab.id;
      showMessage("Reload this YouTube tab to start TubeVeil here.");
    }
  }

  // Never silent about search: name the filters paused or softened here.
  function showSearchNote(search) {
    const quoted = (list) => list.map((l) => '"' + l + '"').join(", ");
    const lines = [];
    if (search && search.paused.length) lines.push("Paused for this search: " + quoted(search.paused) + ".");
    if (search && search.softened.length) lines.push("Covered instead of removed: " + quoted(search.softened) + ".");
    ui.searchNote.textContent = lines.join(" "); // patterns are user data: textContent only
    ui.searchNote.hidden = lines.length === 0;
  }

  ui.enabled.addEventListener("change", async () => {
    const want = ui.enabled.checked;
    try {
      // Read-modify-write the latest stored config, so nothing else is overwritten.
      const latest = await C.loadConfig();
      latest.enabled = want;
      cfg = await C.saveConfig(latest);
    } catch (e) {
      ui.enabled.checked = !want;
      showMessage("Couldn't save: " + String((e && e.message) || e));
      return;
    }
    render();
    refreshCounts();
  });

  ui.reloadTab.addEventListener("click", () => {
    if (tabToReload === null) return;
    chrome.tabs.reload(tabToReload);
    window.close();
  });

  ui.openOptions.addEventListener("click", () => {
    chrome.runtime.openOptionsPage();
    window.close();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync" || !(C.STORAGE_KEY in changes)) return;
    cfg = C.normalizeConfig(changes[C.STORAGE_KEY].newValue);
    render();
    refreshCounts();
  });

  C.loadConfig().then((loaded) => {
    cfg = loaded;
    render();
    refreshCounts();
    // Counts change as the page scrolls/loads more cards; keep them fresh while open.
    setInterval(refreshCounts, REFRESH_MS);
  });
})();
