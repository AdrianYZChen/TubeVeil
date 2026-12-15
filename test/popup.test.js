"use strict";
// Runs the real popup (HTML + scripts) in jsdom with a fake chrome API.
const test = require("node:test");
const { after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM, VirtualConsole } = require("jsdom");
const { KEY, fakeChrome } = require("./helpers/chrome.js");

const EXT = path.join(__dirname, "..", "extension");
const HTML = fs.readFileSync(path.join(EXT, "popup", "popup.html"), "utf8");
const SCRIPTS = ["src/config.js", "popup/popup.js"].map((f) => fs.readFileSync(path.join(EXT, f), "utf8"));
// Close every jsdom window at the end, even after a failed assertion
// (the page's timers would otherwise keep node running).
const openWindows = [];
after(() => openWindows.forEach((w) => w.close()));

const { normalizeConfig } = require("../extension/src/config.js");
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

const YT_TAB = { id: 7, url: "https://www.youtube.com/watch?v=abc" };

async function setup(config, { tabs = [YT_TAB], answer } = {}) {
  const dom = new JSDOM(HTML, { runScripts: "outside-only", virtualConsole: new VirtualConsole() });
  const w = dom.window;
  openWindows.push(w);
  const chrome = fakeChrome(config);
  chrome._tabs = tabs;
  if (answer) chrome._sendMessage = async (id, msg) => answer(id, msg);
  w.chrome = chrome;
  let closed = false;
  const realClose = w.close.bind(w);
  w.close = () => (closed = true); // popup calls window.close() after opening options
  for (const src of SCRIPTS) w.eval(src);
  await tick();
  const $ = (id) => w.document.getElementById(id);
  return {
    w,
    $,
    chrome,
    closed: () => closed,
    stored: () => normalizeConfig(JSON.parse(JSON.stringify(chrome._data[KEY]))),
    shown: (id) => !$(id).hidden,
    close: realClose,
  };
}

const cfg = (extra = {}) => ({
  enabled: true,
  filters: [
    { id: "a", pattern: "x", enabled: true },
    { id: "b", pattern: "y", enabled: false },
    { id: "c", pattern: "z" },
  ],
  ...extra,
});

test("shows counts from the YouTube tab's content script", async () => {
  const asked = [];
  const t = await setup(cfg(), {
    answer: (id, msg) => {
      asked.push([id, msg.type]);
      return { covered: 12, removed: 3, enabled: true };
    },
  });
  assert.deepEqual(asked[0], [7, "tubeveil:counts"]);
  assert.ok(t.shown("counts"));
  assert.ok(!t.shown("tab-message"));
  assert.equal(t.$("covered").textContent, "12");
  assert.equal(t.$("removed").textContent, "3");
  assert.equal(t.$("filters-summary").textContent, "2 of 3 filters active");
  assert.equal(t.$("enabled").checked, true);
  t.close();
});

test("counts refresh while the popup is open", async () => {
  let n = 0;
  const t = await setup(cfg(), { answer: () => ({ covered: ++n, removed: 0, enabled: true }) });
  assert.equal(t.$("covered").textContent, "1");
  await tick(1100);
  assert.ok(Number(t.$("covered").textContent) >= 2);
  t.close();
});

test("not on YouTube: explains instead of showing counts", async () => {
  const t = await setup(cfg(), { tabs: [{ id: 1 }] }); // no url: not a site we can see
  assert.ok(!t.shown("counts"));
  assert.match(t.$("tab-message").textContent, /Open YouTube/);
  t.close();
});

test("YouTube tab without the content script: asks for a reload", async () => {
  const t = await setup(cfg()); // default _sendMessage rejects like Chrome does
  assert.match(t.$("tab-message").textContent, /Reload this YouTube tab/);
  assert.ok(t.shown("reload-tab"));
  t.$("reload-tab").click();
  assert.deepEqual(t.chrome._reloaded, [7]);
  assert.ok(t.closed());
  t.close();
});

test("the Reload button only shows for a YouTube tab that needs it", async () => {
  const off = await setup(cfg(), { tabs: [{ id: 1 }] });
  assert.ok(!off.shown("reload-tab"));
  off.close();
  const ok = await setup(cfg(), { answer: () => ({ covered: 0, removed: 0, enabled: true }) });
  assert.ok(!ok.shown("reload-tab"));
  ok.close();
});

test("master switch saves without touching filters, and the off state shows", async () => {
  const t = await setup(cfg(), { answer: () => ({ covered: 1, removed: 1, enabled: true }) });
  const box = t.$("enabled");
  box.checked = false;
  box.dispatchEvent(new t.w.Event("change"));
  await tick();
  assert.equal(t.stored().enabled, false);
  assert.equal(t.stored().filters.length, 3);
  assert.ok(t.w.document.body.classList.contains("is-off"));
  assert.match(t.$("tab-message").textContent, /off/);

  box.checked = true;
  box.dispatchEvent(new t.w.Event("change"));
  await tick();
  assert.equal(t.stored().enabled, true);
  assert.ok(t.shown("counts"));
  t.close();
});

test("master switch reflects changes made elsewhere", async () => {
  const t = await setup(cfg());
  await t.chrome.storage.sync.set({ [KEY]: cfg({ enabled: false }) });
  await tick();
  assert.equal(t.$("enabled").checked, false);
  t.close();
});

test("Open options opens the options page and closes the popup", async () => {
  const t = await setup();
  assert.equal(t.$("filters-summary").textContent, "No filters yet.");
  t.$("open-options").click();
  assert.equal(t.chrome._optionsOpened, 1);
  assert.ok(t.closed());
  t.close();
});

test("names the page in view, and says when its switch is off", async () => {
  const t = await setup(cfg(), { answer: async () => ({ covered: 2, removed: 0, enabled: true, surface: "upnext", surfaceOn: true }) });
  assert.equal(t.$("surface").textContent, "Up next");
  assert.ok(t.shown("counts"));
  t.close();

  const t2 = await setup(cfg(), { answer: async () => ({ covered: 0, removed: 0, enabled: true, surface: "search", surfaceOn: false }) });
  assert.ok(!t2.shown("counts"));
  assert.match(t2.$("tab-message").textContent, /off for Search results/);
  t2.close();

  const t3 = await setup(cfg(), { answer: async () => ({ covered: 0, removed: 0, enabled: true, surface: "other", surfaceOn: true }) });
  assert.equal(t3.$("surface").textContent, "");
  assert.ok(t3.shown("counts"));
  t3.close();
});

test("on a search page, names paused and softened filters", async () => {
  const search = { query: "nightreign", paused: ["nightreign"], softened: ["elden ring", "<b>x</b>"] };
  const t = await setup(cfg(), { answer: async () => ({ covered: 4, removed: 0, enabled: true, surface: "search", surfaceOn: true, search }) });
  assert.ok(t.shown("search-note"));
  assert.equal(
    t.$("search-note").textContent,
    'Paused for this search: "nightreign". Covered instead of removed: "elden ring", "<b>x</b>".'
  );
  assert.equal(t.$("search-note").children.length, 0, "plain text");
  t.close();

  const t2 = await setup(cfg(), { answer: async () => ({ covered: 0, removed: 0, enabled: true, surface: "search", surfaceOn: true, search: { query: "x", paused: [], softened: [] } }) });
  assert.ok(!t2.shown("search-note"));
  t2.close();
});
