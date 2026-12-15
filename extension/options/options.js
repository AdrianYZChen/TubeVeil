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
    styleRadios: [...document.querySelectorAll('input[name="style"]')],
    blurPx: $("blurPx"),
    blurOut: $("blurOut"),
    blurRow: $("blur-row"),
    color: $("color"),
    colorRow: $("color-row"),
    addForm: $("add-form"),
    addPattern: $("add-pattern"),
    addError: $("add-error"),
    rows: $("filter-rows"),
    table: $("filters"),
    empty: $("empty"),
    count: $("filter-count"),
    rowTemplate: $("row-template"),
    testTitle: $("test-title"),
    testChannel: $("test-channel"),
    testResult: $("test-result"),
  };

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
        quota ? "Couldn't save: too many filters for Chrome sync storage. Remove or shorten some." : "Couldn't save: " + msg,
        "error"
      );
    }
  }

  // ---------- Global settings ----------

  function renderGlobal() {
    ui.enabled.checked = cfg.enabled;
    for (const r of ui.styleRadios) r.checked = r.value === cfg.style.type;
    ui.blurPx.value = String(cfg.style.blurPx);
    ui.blurOut.textContent = cfg.style.blurPx + " px";
    ui.color.value = cfg.style.color.toLowerCase();
    syncStyleControls();
    document.body.classList.toggle("is-off", !cfg.enabled);
  }

  function syncStyleControls() {
    const blur = cfg.style.type === "blur";
    ui.blurPx.disabled = !blur;
    ui.color.disabled = blur;
    ui.blurRow.classList.toggle("disabled", !blur);
    ui.colorRow.classList.toggle("disabled", blur);
  }

  ui.enabled.addEventListener("change", () => {
    cfg.enabled = ui.enabled.checked;
    document.body.classList.toggle("is-off", !cfg.enabled);
    changed();
  });
  for (const r of ui.styleRadios) {
    r.addEventListener("change", () => {
      if (!r.checked) return;
      cfg.style.type = r.value;
      syncStyleControls();
      changed();
    });
  }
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
    tr.querySelector('[data-field="enabled"]').checked = f.enabled;
    syncRow(tr, f);
    return tr;
  }

  // Row state that depends on the filter: invalid pattern, cover locked in remove mode.
  function syncRow(tr, f) {
    const input = tr.querySelector('[data-field="pattern"]');
    const err = M.patternError(f.pattern);
    input.classList.toggle("invalid", !!err);
    input.setAttribute("aria-invalid", err ? "true" : "false");
    input.title = err || "";

    const remove = f.mode === "remove";
    for (const box of tr.querySelectorAll('[data-field="cover"]')) box.disabled = remove;
    tr.querySelector(".cover-cell").classList.toggle("disabled", remove);
    tr.querySelector(".cover-cell").title = remove ? "Remove mode hides the whole video" : "";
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
    cfg.filters = cfg.filters.filter((f) => f.id !== tr.dataset.id);
    const next = tr.nextElementSibling || tr.previousElementSibling;
    tr.remove();
    updateFilterCount();
    // Keep keyboard focus somewhere sensible.
    (next ? next.querySelector('[data-action="delete"]') : ui.addPattern).focus();
    changed();
  });

  ui.addForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const pattern = ui.addPattern.value;
    const err = M.patternError(pattern);
    if (err) {
      ui.addError.textContent = err;
      ui.addError.hidden = false;
      ui.addPattern.classList.add("invalid");
      return;
    }
    const f = C.makeFilter(pattern.trim());
    cfg.filters.push(f);
    ui.rows.appendChild(buildRow(f));
    updateFilterCount();
    ui.addPattern.value = "";
    changed();
  });
  ui.addPattern.addEventListener("input", () => {
    ui.addError.hidden = true;
    ui.addPattern.classList.remove("invalid");
  });

  // ---------- Test box ----------

  function updateTest() {
    const title = ui.testTitle.value;
    const channel = ui.testChannel.value;
    const out = ui.testResult;
    out.textContent = "";
    if (!title.trim() && !channel.trim()) {
      out.appendChild(textEl("p", "hint", "Type a title or channel to see what TubeVeil would do."));
      return;
    }
    const r = M.evaluate({ id: "test", title, channel }, M.compileFilters(cfg.filters));
    const names = { none: "Shown", cover: "Covered", remove: "Removed" };
    out.appendChild(textEl("span", "pill " + r.action, names[r.action]));

    if (r.action === "cover") {
      const parts = M.PART_NAMES.filter((p) => r.parts[p]).map((p) => PART_LABELS[p]);
      out.appendChild(textEl("span", "detail", "Covers: " + (parts.length ? parts.join(", ") : "nothing (label only)")));
    }
    if (r.labels.length) {
      out.appendChild(textEl("span", "detail", "Matched: " + r.labels.map((l) => '"' + l + '"').join(", ")));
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

  // ---------- Load + external changes ----------

  function renderAll() {
    renderGlobal();
    renderFilters();
    updateTest();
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
    renderAll();
    setStatus("Updated from another window", "ok");
  });
})();
