// Options page. Edits a working copy of the config and saves it, debounced,
// to chrome.storage.sync; open YouTube tabs pick changes up live.
"use strict";
(function () {
  const M = globalThis.TubeVeil.matcher;
  const C = globalThis.TubeVeil.config;
  const SAVE_DELAY_MS = 300;
  const PART_LABELS = { thumbnail: "Thumbnail", title: "Title", channel: "Channel", meta: "Meta" };

  const $ = (id) => document.getElementById(id);
  const ui = {
    status: $("status"),
    enabled: $("enabled"),
    blurPx: $("blurPx"),
    blurOut: $("blurOut"),
    color: $("color"),
    surfaces: [...document.querySelectorAll("[data-surface]")],
    addForm: $("add-form"),
    addPattern: $("add-pattern"),
    addError: $("add-error"),
    rows: $("filter-rows"),
    table: $("filters"),
    empty: $("empty"),
    count: $("filter-count"),
    usage: $("storage-usage"),
    rowTemplate: $("row-template"),
    testTitle: $("test-title"),
    testChannel: $("test-channel"),
    testQuery: $("test-query"),
    testResult: $("test-result"),
    undo: $("undo"),
    undoText: $("undo-text"),
    undoButton: $("undo-button"),
    exportButton: $("export"),
    importButton: $("import"),
    importFile: $("import-file"),
    importPanel: $("import-panel"),
    importSummary: $("import-summary"),
    importMerge: $("import-merge"),
    importReplace: $("import-replace"),
    importCancel: $("import-cancel"),
    importMessage: $("import-message"),
  };
  const UNDO_MS = 8000;

  let cfg = C.normalizeConfig(undefined); // working copy, may hold not-yet-saved edits
  // Our recent writes, to recognise them coming back via onChanged (several,
  // in case an echo arrives after the next save has already started).
  const recentSaves = [];
  function rememberSave(json) {
    recentSaves.push(json);
    if (recentSaves.length > 10) recentSaves.shift();
  }
  let saveTimer = null;
  let statusTimer = null;

  // ---------- Saving ----------

  function setStatus(text, kind) {
    clearTimeout(statusTimer);
    ui.status.textContent = text;
    ui.status.className = "status" + (kind ? " " + kind : "");
    if (kind === "ok") statusTimer = setTimeout(() => (ui.status.textContent = ""), 2000);
  }

  function changed() {
    updateTest();
    updateUsage();
    clearTimeout(saveTimer);
    setStatus("Saving…", "pending");
    saveTimer = setTimeout(save, SAVE_DELAY_MS);
  }

  async function save() {
    saveTimer = null;
    try {
      // Filters with an empty pattern are dropped by normalisation; they stay
      // in the working copy (and on screen) so the user can finish typing.
      const clean = C.normalizeConfig(cfg);
      rememberSave(JSON.stringify(clean));
      await C.saveConfig(clean);
      setStatus("Saved ✓", "ok");
    } catch (e) {
      const msg = String((e && e.message) || e);
      const quota = /quota/i.test(msg);
      setStatus(
        quota
          ? "Couldn't save: filters use " + usagePercent() + "% of Chrome's sync storage limit. Remove or shorten some."
          : "Couldn't save: " + msg,
        "error"
      );
    }
  }

  // ---------- Storage usage ----------

  function usagePercent() {
    return Math.ceil((C.storageBytes(cfg) / C.QUOTA_BYTES_PER_ITEM) * 100);
  }

  function updateUsage() {
    const pct = usagePercent();
    ui.usage.textContent = "Using " + pct + "% of Chrome's sync storage for settings" + (pct > 100 ? ": too much to save." : ".");
    ui.usage.className = "usage" + (pct > 100 ? " over" : pct >= 85 ? " near" : "");
  }

  // ---------- Global settings ----------

  function renderGlobal() {
    ui.enabled.checked = cfg.enabled;
    ui.blurPx.value = String(cfg.style.blurPx);
    ui.blurOut.textContent = cfg.style.blurPx + " px";
    ui.color.value = cfg.style.color.toLowerCase();
    for (const box of ui.surfaces) box.checked = cfg.surfaces[box.dataset.surface] !== false;
    document.body.classList.toggle("is-off", !cfg.enabled);
  }

  for (const box of ui.surfaces) {
    box.addEventListener("change", () => {
      cfg.surfaces[box.dataset.surface] = box.checked;
      changed();
    });
  }

  ui.enabled.addEventListener("change", () => {
    cfg.enabled = ui.enabled.checked;
    document.body.classList.toggle("is-off", !cfg.enabled);
    changed();
  });
  ui.blurPx.addEventListener("input", () => {
    cfg.style.blurPx = Number(ui.blurPx.value);
    ui.blurOut.textContent = cfg.style.blurPx + " px";
    changed();
  });
  ui.color.addEventListener("input", () => {
    cfg.style.color = ui.color.value;
    changed();
  });

  // ---------- Filters table ----------

  function filterById(id) {
    return cfg.filters.find((f) => f.id === id);
  }

  function renderFilters() {
    ui.rows.textContent = "";
    for (const f of cfg.filters) ui.rows.appendChild(buildRow(f));
    updateFilterCount();
  }

  function updateFilterCount() {
    const n = cfg.filters.length;
    ui.empty.hidden = n > 0;
    ui.table.hidden = n === 0;
    ui.count.textContent = n ? "(" + n + ")" : "";
  }

  function buildRow(f) {
    const tr = ui.rowTemplate.content.firstElementChild.cloneNode(true);
    tr.dataset.id = f.id;
    tr.querySelector('[data-field="pattern"]').value = f.pattern;
    for (const box of tr.querySelectorAll('[data-field="fields"]')) box.checked = f.fields.includes(box.value);
    tr.querySelector('[data-field="mode"]').value = f.mode;
    for (const box of tr.querySelectorAll('[data-field="cover"]')) box.checked = !!f.cover[box.value];
    tr.querySelector('[data-field="style"]').value = f.style;
    tr.querySelector('[data-field="search"]').value = f.search;
    tr.querySelector('[data-field="enabled"]').checked = f.enabled;
    syncRow(tr, f);
    return tr;
  }

  // Row state that depends on the filter: invalid pattern or warning, cover
  // and style locked in remove mode.
  function syncRow(tr, f) {
    const input = tr.querySelector('[data-field="pattern"]');
    const err = M.patternError(f.pattern);
    const warn = err ? null : M.patternWarning(f.pattern);
    input.classList.toggle("invalid", !!err);
    input.classList.toggle("warning", !!warn);
    input.setAttribute("aria-invalid", err ? "true" : "false");
    input.title = err || warn || "";

    const remove = f.mode === "remove";
    const lockedTip = remove ? "Remove mode hides the whole video" : "";
    for (const box of tr.querySelectorAll('[data-field="cover"]')) box.disabled = remove;
    tr.querySelector('[data-field="style"]').disabled = remove;
    for (const cell of tr.querySelectorAll(".cover-cell, .style-cell")) {
      cell.classList.toggle("disabled", remove);
      cell.title = lockedTip;
    }
    tr.classList.toggle("off", !f.enabled);
  }

  function onRowEdit(e) {
    const el = e.target;
    const field = el.dataset && el.dataset.field;
    const tr = el.closest("tr[data-id]");
    if (!field || !tr) return;
    const f = filterById(tr.dataset.id);
    if (!f) return;

    if (field === "pattern") {
      f.pattern = el.value;
    } else if (field === "fields") {
      const picked = [...tr.querySelectorAll('[data-field="fields"]')].filter((b) => b.checked).map((b) => b.value);
      if (picked.length === 0) {
        // A filter must look somewhere; keep the box that was just unticked.
        el.checked = true;
        return;
      }
      f.fields = picked;
    } else if (field === "mode") {
      f.mode = el.value;
    } else if (field === "cover") {
      f.cover[el.value] = el.checked;
    } else if (field === "style") {
      f.style = el.value;
    } else if (field === "search") {
      f.search = el.value;
    } else if (field === "enabled") {
      f.enabled = el.checked;
    } else {
      return;
    }
    syncRow(tr, f);
    changed();
  }
  ui.rows.addEventListener("input", onRowEdit);
  ui.rows.addEventListener("change", (e) => {
    // Text inputs already handled on "input".
    if (e.target.dataset.field !== "pattern") onRowEdit(e);
  });

  ui.rows.addEventListener("click", (e) => {
    const btn = e.target.closest('[data-action="delete"]');
    if (!btn) return;
    const tr = btn.closest("tr[data-id]");
    const index = cfg.filters.findIndex((f) => f.id === tr.dataset.id);
    if (index < 0) return;
    const [deleted] = cfg.filters.splice(index, 1);
    const next = tr.nextElementSibling || tr.previousElementSibling;
    tr.remove();
    updateFilterCount();
    offerUndo(deleted, index);
    // Keep keyboard focus somewhere sensible.
    (next ? next.querySelector('[data-action="delete"]') : ui.addPattern).focus();
    changed();
  });

  // ---------- Undo the last delete ----------

  let lastDeleted = null; // { filter, index }
  let undoTimer = null;

  function offerUndo(filter, index) {
    lastDeleted = { filter, index };
    ui.undoText.textContent = 'Deleted "' + filter.pattern + '".'; // user data: textContent
    ui.undo.hidden = false;
    clearTimeout(undoTimer);
    undoTimer = setTimeout(hideUndo, UNDO_MS);
  }

  function hideUndo() {
    clearTimeout(undoTimer);
    lastDeleted = null;
    ui.undo.hidden = true;
  }

  ui.undoButton.addEventListener("click", () => {
    if (!lastDeleted) return;
    const { filter, index } = lastDeleted;
    hideUndo();
    if (filterById(filter.id)) return; // already back (e.g. from another window)
    cfg.filters.splice(Math.min(index, cfg.filters.length), 0, filter);
    renderFilters();
    const row = [...ui.rows.children].find((tr) => tr.dataset.id === filter.id);
    if (row) row.querySelector('[data-field="pattern"]').focus();
    changed();
  });

  ui.addForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const pattern = ui.addPattern.value;
    const err = M.patternError(pattern);
    if (err) {
      showAddMessage(err, "error");
      return;
    }
    const f = C.makeFilter(pattern.trim());
    cfg.filters.push(f);
    ui.rows.appendChild(buildRow(f));
    updateFilterCount();
    ui.addPattern.value = "";
    showAddMessage(null);
    changed();
  });
  ui.addPattern.addEventListener("input", () => {
    // Live hint while typing (e.g. a regex missing its closing slash); errors
    // only appear on submit so an empty box isn't flagged.
    showAddMessage(M.patternWarning(ui.addPattern.value), "warning");
  });

  function showAddMessage(text, kind) {
    ui.addError.textContent = text || "";
    ui.addError.hidden = !text;
    ui.addError.classList.toggle("is-warning", kind === "warning");
    ui.addPattern.classList.toggle("invalid", !!text && kind === "error");
    ui.addPattern.classList.toggle("warning", !!text && kind === "warning");
  }

  // ---------- Export / import ----------

  ui.exportButton.addEventListener("click", () => {
    const data = JSON.stringify(C.exportData(cfg), null, 2);
    const a = document.createElement("a");
    a.href = "data:application/json;charset=utf-8," + encodeURIComponent(data);
    a.download = "tubeveil-settings-" + new Date().toISOString().slice(0, 10) + ".json";
    document.body.appendChild(a);
    a.click();
    a.remove();
  });

  let pendingImport = null; // parsed config waiting for "add" or "replace"

  function showImportMessage(text, kind) {
    ui.importMessage.textContent = text || "";
    ui.importMessage.hidden = !text;
    ui.importMessage.className = "import-message" + (kind ? " " + kind : "");
  }

  function closeImport() {
    pendingImport = null;
    ui.importPanel.hidden = true;
    ui.importFile.value = "";
  }

  ui.importButton.addEventListener("click", () => ui.importFile.click());

  ui.importFile.addEventListener("change", async () => {
    const file = ui.importFile.files && ui.importFile.files[0];
    if (!file) return;
    showImportMessage(null);
    try {
      pendingImport = C.parseImport(await file.text());
    } catch (e) {
      closeImport();
      showImportMessage("Couldn't import: " + String((e && e.message) || e), "error");
      return;
    }
    const n = pendingImport.filters.length;
    const fresh = C.mergeConfigs(cfg, pendingImport).added;
    ui.importSummary.textContent =
      "The file has " + n + " filter" + (n === 1 ? "" : "s") + ", " + fresh + " not in your list. " +
      "Add them to your filters, or replace all your filters and settings with the file's?";
    ui.importPanel.hidden = false;
    ui.importMerge.focus();
  });

  function applyImport(next, message) {
    if (C.storageBytes(next) > C.QUOTA_BYTES_PER_ITEM) {
      showImportMessage("Couldn't import: the result is too big for Chrome's sync storage. Remove some filters first.", "error");
      return;
    }
    closeImport();
    hideUndo();
    clearTimeout(saveTimer);
    cfg = next;
    renderAll();
    changed();
    showImportMessage(message, "ok");
  }

  ui.importMerge.addEventListener("click", () => {
    if (!pendingImport) return;
    const { config, added, skipped } = C.mergeConfigs(cfg, pendingImport);
    applyImport(
      config,
      "Added " + added + " filter" + (added === 1 ? "" : "s") + (skipped ? " (" + skipped + " already in your list)." : ".")
    );
  });
  ui.importReplace.addEventListener("click", () => {
    if (!pendingImport) return;
    const n = pendingImport.filters.length;
    applyImport(pendingImport, "Replaced your settings with the file's (" + n + " filter" + (n === 1 ? "" : "s") + ").");
  });
  ui.importCancel.addEventListener("click", () => {
    closeImport();
    ui.importButton.focus();
  });

  // ---------- Test box ----------

  function updateTest() {
    const title = ui.testTitle.value;
    const channel = ui.testChannel.value;
    const query = ui.testQuery.value;
    const out = ui.testResult;
    out.textContent = "";
    if (!title.trim() && !channel.trim()) {
      out.appendChild(textEl("p", "hint", "Type a title or channel to see what TubeVeil would do."));
      return;
    }
    const compiled = M.compileFilters(cfg.filters);
    const ctx = query.trim() ? M.searchContext(query, compiled) : undefined;
    const r = M.evaluate({ id: "test", title, channel }, compiled, ctx);
    const names = { none: "Shown", cover: "Covered", remove: "Removed" };
    out.appendChild(textEl("span", "pill " + r.action, names[r.action]));

    if (r.action === "cover") {
      const parts = M.PART_NAMES.filter((p) => r.parts[p]).map((p) => PART_LABELS[p] + " (" + r.styles[p] + ")");
      out.appendChild(textEl("span", "detail", "Covers: " + (parts.length ? parts.join(", ") : "nothing (label only)")));
    }
    const quoted = (list) => list.map((l) => '"' + l + '"').join(", ");
    if (r.labels.length) out.appendChild(textEl("span", "detail", "Matched: " + quoted(r.labels)));
    if (r.softened.length) {
      out.appendChild(textEl("span", "detail", "Covered instead of removed (related to the search): " + quoted(r.softened)));
    }
    if (ctx) {
      const paused = compiled.filter((cf) => cf && ctx.paused.has(cf.filter.id) && cf.filter.enabled).map((cf) => cf.label);
      if (paused.length) out.appendChild(textEl("span", "detail", "Paused for this search: " + quoted(paused)));
      out.appendChild(
        textEl("span", "detail", "On a real search page, a Remove filter that would hide more than half the results also covers instead.")
      );
    }
    if (!cfg.enabled) out.appendChild(textEl("span", "detail warn", "TubeVeil is turned off, so nothing is applied right now."));
  }

  function textEl(tag, className, text) {
    const el = document.createElement(tag);
    el.className = className;
    el.textContent = text; // user-provided text: never innerHTML
    return el;
  }

  ui.testTitle.addEventListener("input", updateTest);
  ui.testChannel.addEventListener("input", updateTest);
  ui.testQuery.addEventListener("input", updateTest);

  // ---------- Load + external changes ----------

  function renderAll() {
    renderGlobal();
    renderFilters();
    updateTest();
    updateUsage();
  }

  C.loadConfig().then((loaded) => {
    cfg = loaded;
    renderAll();
  });

  // Changes made elsewhere (the popup, another options tab).
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync" || !(C.STORAGE_KEY in changes)) return;
    const incoming = C.normalizeConfig(changes[C.STORAGE_KEY].newValue);
    const json = JSON.stringify(incoming);
    const own = recentSaves.indexOf(json);
    if (own >= 0) {
      recentSaves.splice(0, own + 1); // our own save echoing back
      return;
    }
    recentSaves.length = 0;
    clearTimeout(saveTimer);
    saveTimer = null;
    cfg = incoming;
    hideUndo();
    renderAll();
    setStatus("Updated from another window", "ok");
  });
})();
