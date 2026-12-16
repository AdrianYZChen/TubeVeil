"use strict";
// Runs the real options page (HTML + scripts) in jsdom with a fake chrome.storage.
const test = require("node:test");
const { after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM, VirtualConsole } = require("jsdom");
const { KEY, fakeChrome } = require("./helpers/chrome.js");

const EXT = path.join(__dirname, "..", "extension");
const HTML = fs.readFileSync(path.join(EXT, "options", "options.html"), "utf8");
const SCRIPTS = ["src/matcher.js", "src/config.js", "options/options.js"].map((f) =>
  fs.readFileSync(path.join(EXT, f), "utf8")
);

// Close every jsdom window at the end, even after a failed assertion
// (the page's timers would otherwise keep node running).
const openWindows = [];
after(() => openWindows.forEach((w) => w.close()));

const { normalizeConfig } = require("../extension/src/config.js");
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const SAVE_WAIT = 400; // > 300 ms debounce

async function setup(config) {
  const dom = new JSDOM(HTML, { runScripts: "outside-only", virtualConsole: new VirtualConsole() });
  const w = dom.window;
  openWindows.push(w);
  w.chrome = fakeChrome(config);
  for (const src of SCRIPTS) w.eval(src);
  await tick();
  const doc = w.document;
  const $ = (id) => doc.getElementById(id);
  return {
    w,
    doc,
    $,
    chrome: w.chrome,
    // JSON copy: objects made inside the jsdom window have that realm's
    // prototypes, which strict deepEqual would reject.
    // Decoded from the compact stored form; JSON copy because objects made in
    // the jsdom window have that realm's prototypes (strict deepEqual rejects them).
    stored: () => normalizeConfig(JSON.parse(JSON.stringify(w.chrome._data[KEY]))),
    raw: () => JSON.parse(JSON.stringify(w.chrome._data[KEY])),
    rows: () => [...doc.querySelectorAll("#filter-rows tr")],
    field: (row, name, value) =>
      row.querySelector('[data-field="' + name + '"]' + (value ? '[value="' + value + '"]' : "")),
    // Simulate the user editing a control.
    type: (el, value) => {
      el.value = value;
      el.dispatchEvent(new w.Event("input", { bubbles: true }));
    },
    toggle: (el) => {
      el.checked = !el.checked;
      el.dispatchEvent(new w.Event("input", { bubbles: true }));
      el.dispatchEvent(new w.Event("change", { bubbles: true }));
    },
    select: (el, value) => {
      el.value = value;
      el.dispatchEvent(new w.Event("change", { bubbles: true }));
    },
    add: (pattern) => {
      $("add-pattern").value = pattern;
      $("add-form").dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true }));
    },
    close: () => w.close(),
  };
}

const sample = {
  enabled: true,
  style: { blurPx: 20, color: "#123456" },
  filters: [
    { id: "f_a", pattern: "spoiler", fields: ["title"], mode: "reveal", cover: { thumbnail: true, title: false, channel: true, meta: false }, style: "solid", enabled: true },
    { id: "f_b", pattern: "/gta ?6/", fields: ["title", "channel"], mode: "remove", cover: {}, style: "blur", enabled: false },
  ],
};

test("renders the stored config", async () => {
  const t = await setup(sample);
  assert.equal(t.$("enabled").checked, true);
  assert.equal(t.doc.querySelector('input[name="style"]'), null, "no global style choice any more");
  assert.equal(t.$("blurPx").value, "20");
  assert.equal(t.$("color").value, "#123456");

  const [a, b] = t.rows();
  assert.equal(t.rows().length, 2);
  assert.equal(t.field(a, "pattern").value, "spoiler");
  assert.equal(t.field(a, "fields", "title").checked, true);
  assert.equal(t.field(a, "fields", "channel").checked, false);
  assert.equal(t.field(a, "mode").value, "reveal");
  assert.equal(t.field(a, "cover", "channel").checked, true);
  assert.equal(t.field(a, "style").value, "solid");
  assert.equal(t.field(a, "style").disabled, false);
  assert.equal(t.field(b, "mode").value, "remove");
  assert.equal(t.field(b, "cover", "thumbnail").disabled, true, "cover locked in remove mode");
  assert.equal(t.field(b, "style").disabled, true, "style locked in remove mode");
  assert.equal(t.field(b, "enabled").checked, false);
  assert.equal(t.$("filter-count").textContent, "(2)");
  assert.equal(t.$("empty").hidden, true);
  t.close();
});

test("empty storage shows defaults and the empty state", async () => {
  const t = await setup();
  assert.equal(t.rows().length, 0);
  assert.equal(t.$("empty").hidden, false);
  assert.equal(t.$("blurPx").value, "14");
  assert.equal(t.$("color").value, "#1f1f1f");
  t.close();
});

test("Add filter (Enter) uses the defaults and saves", async () => {
  const t = await setup();
  t.add("  minecraft ");
  assert.equal(t.rows().length, 1);
  assert.equal(t.$("add-pattern").value, "");
  await tick(SAVE_WAIT);
  const [f] = t.stored().filters;
  assert.equal(f.pattern, "minecraft");
  assert.deepEqual(f.fields, ["title", "channel"]);
  assert.equal(f.mode, "reveal");
  assert.deepEqual(f.cover, { thumbnail: true, title: true, channel: false, meta: false });
  assert.equal(f.style, "blur");
  assert.equal(f.enabled, true);
  assert.equal(t.$("status").textContent, "Saved ✓");
  t.close();
});

test("Add refuses empty and invalid patterns with a message", async () => {
  const t = await setup();
  t.add("   ");
  assert.equal(t.rows().length, 0);
  assert.equal(t.$("add-error").hidden, false);
  t.add("/(oops/");
  assert.equal(t.rows().length, 0);
  assert.match(t.$("add-error").textContent, /Invalid regex/);
  t.type(t.$("add-pattern"), "ok now");
  assert.equal(t.$("add-error").hidden, true);
  t.close();
});

test("editing a pattern to an invalid regex flags it and keeps it", async () => {
  const t = await setup(sample);
  const input = t.field(t.rows()[0], "pattern");
  t.type(input, "/(broken/");
  assert.ok(input.classList.contains("invalid"));
  assert.match(input.title, /^Invalid regex: /);
  assert.equal(input.getAttribute("aria-invalid"), "true");
  await tick(SAVE_WAIT);
  assert.equal(t.stored().filters[0].pattern, "/(broken/");
  t.type(input, "/fixed/");
  assert.ok(!input.classList.contains("invalid"));
  assert.equal(input.title, "");
  t.close();
});

test("edits are debounced into one save", async () => {
  const t = await setup(sample);
  const input = t.field(t.rows()[0], "pattern");
  for (const v of ["s", "sp", "spo", "spoi"]) t.type(input, v);
  assert.equal(t.$("status").textContent, "Saving…");
  assert.equal(t.chrome._sets, 0);
  await tick(SAVE_WAIT);
  assert.equal(t.chrome._sets, 1);
  assert.equal(t.stored().filters[0].pattern, "spoi");
  t.close();
});

test("own saves don't rebuild the table (focus and caret survive)", async () => {
  const t = await setup(sample);
  const row = t.rows()[0];
  t.type(t.field(row, "pattern"), "spoilers");
  await tick(SAVE_WAIT);
  assert.equal(t.rows()[0], row, "same row element after save");
  t.close();
});

test("mode, fields, cover and enabled edits are saved; cover locks in remove mode", async () => {
  const t = await setup(sample);
  const row = t.rows()[0];
  t.toggle(t.field(row, "fields", "channel"));
  t.toggle(t.field(row, "cover", "meta"));
  t.toggle(t.field(row, "enabled"));
  t.select(t.field(row, "mode"), "remove");
  assert.equal(t.field(row, "cover", "thumbnail").disabled, true);
  assert.ok(row.classList.contains("off"));
  await tick(SAVE_WAIT);
  const f = t.stored().filters[0];
  assert.deepEqual(f.fields, ["title", "channel"]);
  assert.equal(f.cover.meta, true);
  assert.equal(f.enabled, false);
  assert.equal(f.mode, "remove");

  t.select(t.field(row, "mode"), "reveal");
  assert.equal(t.field(row, "cover", "thumbnail").disabled, false);
  t.close();
});

test("the last 'match in' box can't be unticked", async () => {
  const t = await setup(sample); // filter a: title only
  const row = t.rows()[0];
  const title = t.field(row, "fields", "title");
  t.toggle(title);
  assert.equal(title.checked, true);
  await tick(SAVE_WAIT);
  assert.deepEqual(t.stored().filters[0].fields, ["title"]);
  t.close();
});

test("delete removes the row and the stored filter", async () => {
  const t = await setup(sample);
  t.rows()[0].querySelector('[data-action="delete"]').click();
  assert.equal(t.rows().length, 1);
  assert.equal(t.$("filter-count").textContent, "(1)");
  await tick(SAVE_WAIT);
  assert.deepEqual(t.stored().filters.map((f) => f.id), ["f_b"]);
  t.rows()[0].querySelector('[data-action="delete"]').click();
  assert.equal(t.$("empty").hidden, false);
  t.close();
});

test("global settings are saved", async () => {
  const t = await setup(sample);
  t.toggle(t.$("enabled"));
  t.type(t.$("blurPx"), "27");
  assert.equal(t.$("blurOut").textContent, "27 px");
  t.type(t.$("color"), "#abcdef");
  await tick(SAVE_WAIT);
  assert.equal(t.stored().enabled, false);
  assert.deepEqual(t.stored().style, { blurPx: 27, color: "#abcdef" });
  assert.ok(t.doc.body.classList.contains("is-off"));
  t.close();
});

test("test box shows the live evaluate() result for unsaved edits", async () => {
  const t = await setup(sample);
  const out = t.$("test-result");
  assert.match(out.textContent, /Type a title/);

  t.type(t.$("test-title"), "Huge SPOILER inside");
  assert.match(out.textContent, /Covered/);
  assert.match(out.textContent, /Covers: Thumbnail \(solid\), Channel \(solid\)/);
  assert.match(out.textContent, /Matched: "spoiler"/);

  t.type(t.$("test-title"), "GTA 6 trailer"); // matches a disabled remove filter
  assert.match(out.textContent, /^Shown/);
  t.toggle(t.field(t.rows()[1], "enabled")); // enable it, not saved yet
  assert.match(out.textContent, /^Removed/);
  assert.match(out.textContent, /Matched: "\/gta \?6\/"/);
  t.close();
});

test("test box escapes HTML in input and patterns", async () => {
  const t = await setup();
  t.add("<b>x</b>");
  t.type(t.$("test-title"), "<b>x</b> <img src=y>");
  assert.equal(t.$("test-result").querySelector("b, img"), null);
  t.close();
});

test("quota errors are shown", async () => {
  const t = await setup(sample);
  t.chrome._failWith = new Error("QUOTA_BYTES_PER_ITEM quota exceeded");
  t.add("one more");
  await tick(SAVE_WAIT);
  assert.match(t.$("status").textContent, /sync storage limit/);
  assert.ok(t.$("status").classList.contains("error"));
  t.chrome._failWith = null;
  t.add("and another");
  await tick(SAVE_WAIT);
  assert.equal(t.$("status").textContent, "Saved ✓");
  t.close();
});

test("changes from another window re-render the page", async () => {
  const t = await setup(sample);
  await t.chrome.storage.sync.set({ [KEY]: { ...sample, enabled: false, filters: [sample.filters[1]] } });
  await tick();
  assert.equal(t.$("enabled").checked, false);
  assert.equal(t.rows().length, 1);
  assert.equal(t.$("status").textContent, "Updated from another window");
  t.close();
});

test("per-filter style select is saved", async () => {
  const t = await setup(sample);
  const row = t.rows()[0];
  t.select(t.field(row, "style"), "blur");
  await tick(SAVE_WAIT);
  assert.equal(t.stored().filters[0].style, "blur");
  t.select(t.field(row, "mode"), "remove");
  assert.equal(t.field(row, "style").disabled, true);
  t.close();
});

test("slash patterns that are plain text get an amber warning, not an error", async () => {
  const t = await setup(sample);
  const input = t.field(t.rows()[0], "pattern");
  t.type(input, "/(oops");
  assert.ok(input.classList.contains("warning"));
  assert.ok(!input.classList.contains("invalid"));
  assert.match(input.title, /plain text/);
  t.type(input, "/(oops/");
  assert.ok(input.classList.contains("invalid"));
  assert.ok(!input.classList.contains("warning"));

  // Live hint in the add box; adding still works (it's valid plain text).
  t.type(t.$("add-pattern"), "/r/gaming");
  assert.equal(t.$("add-error").hidden, false);
  assert.ok(t.$("add-error").classList.contains("is-warning"));
  t.add("/r/gaming");
  assert.equal(t.rows().length, 3);
  assert.equal(t.$("add-error").hidden, true);
  assert.ok(t.field(t.rows()[2], "pattern").classList.contains("warning"));
  t.close();
});

test("storage usage is shown and updates as filters are added", async () => {
  const t = await setup(sample);
  const usage = t.$("storage-usage");
  const pct = () => Number(usage.textContent.match(/(\d+)%/)[1]);
  const before = pct();
  assert.ok(before >= 1 && before < 10, usage.textContent);
  for (let i = 0; i < 3; i++) t.add("a fairly long keyword to add some bytes " + i);
  assert.ok(pct() > before, before + " -> " + pct());
  assert.ok(!usage.classList.contains("over"));
  t.close();
});

test("settings too big to fit are refused before writing, with the usage shown", async () => {
  const t = await setup(sample);
  for (let i = 0; i < 160; i++) t.add("a long keyword number " + i + " that takes room");
  await tick(SAVE_WAIT);
  assert.ok(t.$("storage-usage").classList.contains("over"));
  assert.match(t.$("status").textContent, /Couldn't save: filters use \d+% of Chrome's sync storage limit/);
  assert.equal(t.chrome._sets, 0, "nothing written");
  assert.equal(t.stored().filters.length, 2, "stored config untouched");
  t.close();
});

test("saves use the compact stored format", async () => {
  const t = await setup(sample);
  t.add("minecraft");
  await tick(SAVE_WAIT);
  const raw = t.raw();
  assert.equal(raw.v, 2);
  assert.ok(Array.isArray(raw.f[2]));
  assert.equal(raw.f[2][1], "minecraft");
  t.close();
});

test("surface switches render and save", async () => {
  const t = await setup({ ...sample, surfaces: { search: false } });
  const box = (name) => t.doc.querySelector('[data-surface="' + name + '"]');
  assert.equal(box("home").checked, true);
  assert.equal(box("search").checked, false);
  t.toggle(box("shorts"));
  t.toggle(box("search"));
  await tick(SAVE_WAIT);
  assert.deepEqual(t.stored().surfaces, { home: true, upnext: true, search: true, subs: true, shorts: false });
  assert.equal(t.raw().s, 16);
  t.close();
});

test("'In search' select is saved; the test box can simulate a search", async () => {
  const t = await setup({
    filters: [
      { id: "a", pattern: "elden ring", mode: "remove" },
      { id: "b", pattern: "ring of fire", mode: "remove" },
    ],
  });
  t.type(t.$("test-title"), "Elden Ring of Fire");
  assert.match(t.$("test-result").textContent, /Removed/);
  t.type(t.$("test-query"), "elden ring dlc");
  const out = t.$("test-result").textContent;
  assert.match(out, /Covered/);
  assert.match(out, /Covered instead of removed \(related to the search\): "ring of fire"/);
  assert.match(out, /Paused for this search: "elden ring"/);

  t.select(t.field(t.rows()[1], "search"), "always");
  assert.match(t.$("test-result").textContent, /Removed/);
  await tick(SAVE_WAIT);
  assert.deepEqual(t.stored().filters.map((f) => f.search), ["auto", "always"]);
  t.close();
});

test("delete offers Undo, which restores the filter in place and saves", async () => {
  const t = await setup(sample);
  const before = t.stored().filters.map((f) => f.id);
  t.rows()[0].querySelector('[data-action="delete"]').click();
  await tick(SAVE_WAIT);
  assert.ok(!t.$("undo").hidden);
  assert.match(t.$("undo-text").textContent, /Deleted "spoiler"/);
  assert.equal(t.stored().filters.length, before.length - 1);
  t.$("undo-button").click();
  await tick(SAVE_WAIT);
  assert.ok(t.$("undo").hidden);
  assert.deepEqual(t.stored().filters.map((f) => f.id), before);
  assert.deepEqual(t.rows().map((r) => r.dataset.id), before);
  t.close();
});

test("export downloads the settings as a JSON file", async () => {
  const t = await setup(sample);
  let link = null;
  t.w.HTMLAnchorElement.prototype.click = function () {
    link = { href: this.href, download: this.download };
  };
  t.$("export").click();
  assert.match(link.download, /^tubeveil-settings-\d{4}-\d{2}-\d{2}\.json$/);
  const prefix = "data:application/json;charset=utf-8,";
  assert.ok(link.href.startsWith(prefix));
  const data = JSON.parse(decodeURIComponent(link.href.slice(prefix.length)));
  assert.equal(data.tubeveil, 1);
  assert.deepEqual(data.config, t.stored());
  t.close();
});

// Simulate picking a file in the import dialog.
async function pickFile(t, text) {
  const input = t.$("import-file");
  Object.defineProperty(input, "files", { configurable: true, value: [{ name: "x.json", text: async () => text }] });
  input.dispatchEvent(new t.w.Event("change", { bubbles: true }));
  await tick();
}

test("import: add to my filters merges and skips duplicates", async () => {
  const t = await setup(sample);
  const file = JSON.stringify({ tubeveil: 1, config: { style: { blurPx: 5 }, filters: [{ pattern: "SPOILER" }, { pattern: "brand new" }] } });
  await pickFile(t, file);
  assert.ok(!t.$("import-panel").hidden);
  assert.match(t.$("import-summary").textContent, /2 filters, 1 not in your list/);
  t.$("import-merge").click();
  await tick(SAVE_WAIT);
  assert.ok(t.$("import-panel").hidden);
  assert.match(t.$("import-message").textContent, /Added 1 filter \(1 already/);
  const s = t.stored();
  assert.equal(s.style.blurPx, 20); // my settings kept
  assert.equal(s.filters.at(-1).pattern, "brand new");
  assert.equal(t.rows().length, s.filters.length);
  t.close();
});

test("import: replace takes the file's settings and filters", async () => {
  const t = await setup(sample);
  await pickFile(t, JSON.stringify({ enabled: true, style: { blurPx: 5, color: "#000000" }, filters: [{ pattern: "only" }] }));
  t.$("import-replace").click();
  await tick(SAVE_WAIT);
  const s = t.stored();
  assert.equal(s.style.blurPx, 5);
  assert.deepEqual(s.filters.map((f) => f.pattern), ["only"]);
  assert.equal(t.$("blurPx").value, "5");
  t.close();
});

test("import: bad files and oversized results are refused without changes", async () => {
  const t = await setup(sample);
  const sets = t.chrome._sets;
  await pickFile(t, "{oops");
  assert.ok(t.$("import-panel").hidden);
  assert.match(t.$("import-message").textContent, /Couldn't import: .*valid JSON/);
  const big = { filters: Array.from({ length: 300 }, (_, i) => ({ pattern: "a much longer keyword phrase " + i })) };
  await pickFile(t, JSON.stringify(big));
  t.$("import-merge").click();
  await tick(SAVE_WAIT);
  assert.match(t.$("import-message").textContent, /too big/);
  assert.equal(t.chrome._sets, sets);
  t.$("import-cancel").click();
  assert.ok(t.$("import-panel").hidden);
  t.close();
});
