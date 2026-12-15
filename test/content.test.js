"use strict";
// Runs the real content scripts inside jsdom with a fake chrome.storage.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const { fixture, pageBody, pageHtml, HOME, SIDEBAR } = require("./helpers/page.js");

const KEY = "tubeveil.config";
const SCRIPTS = ["matcher.js", "config.js", "selectors.js", "content.js"].map((f) =>
  fs.readFileSync(path.join(__dirname, "..", "extension", "src", f), "utf8")
);

function fakeChrome(initialConfig) {
  const data = initialConfig ? { [KEY]: initialConfig } : {};
  const listeners = [];
  return {
    storage: {
      sync: {
        async get(key) {
          return key in data ? { [key]: data[key] } : {};
        },
        async set(obj) {
          const changes = {};
          for (const k of Object.keys(obj)) changes[k] = { oldValue: data[k], newValue: obj[k] };
          Object.assign(data, obj);
          for (const l of listeners) l(changes, "sync");
        },
      },
      onChanged: {
        addListener(l) {
          listeners.push(l);
        },
      },
    },
  };
}

const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));

// `html` is the initial page; scripts run after it is parsed, then the full scan runs.
async function setup(config, html = pageHtml()) {
  const dom = new JSDOM(html, { runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  w.chrome = fakeChrome(config);
  for (const src of SCRIPTS) w.eval(src);
  await tick();
  const doc = w.document;
  return {
    w,
    doc,
    setConfig: async (cfg) => {
      await w.chrome.storage.sync.set({ [KEY]: cfg });
      await tick();
    },
    card: (id) => {
      const a = doc.querySelector('a[href*="/watch?v=' + id + '"]');
      return w.TubeVeil.selectors.cardFor(a);
    },
    close: () => w.close(),
  };
}

function cfg(filters, extra = {}) {
  return { enabled: true, filters, ...extra };
}
function f(pattern, mode = "remove", extra = {}) {
  return { id: "f_" + pattern.replace(/\W/g, ""), pattern, mode, ...extra };
}

const removed = (card) => card.getAttribute("data-tv-state") === "removed";

test("remove filter hides matching home and sidebar cards, leaves others", async () => {
  const t = await setup(cfg([f("anti-looksmaxxers"), f("CIA officer")]));
  assert.ok(removed(t.card(HOME.id)));
  assert.ok(removed(t.card(SIDEBAR.id)));
  t.close();

  const t2 = await setup(cfg([f("honesty box")]));
  assert.ok(!removed(t2.card(HOME.id)));
  assert.ok(removed(t2.card(SIDEBAR.id)));
  t2.close();
});

test("channel filters match the channel name", async () => {
  const t = await setup(cfg([f("jubilee", "remove", { fields: ["channel"] })]));
  assert.ok(removed(t.card(HOME.id)));
  assert.ok(!removed(t.card(SIDEBAR.id)));
  t.close();
});

test("every card is marked done, including Shorts and ads, so none stay hidden", async () => {
  const t = await setup(cfg([]));
  const cards = t.w.TubeVeil.selectors.findCards(t.doc);
  assert.equal(cards.length, 8);
  for (const c of cards) assert.ok(c.hasAttribute("data-tv-done"));
  t.close();
});

test("pending style hides unprocessed cards only while enabled", async () => {
  const t = await setup(cfg([]));
  const style = t.doc.getElementById("tubeveil-pending");
  assert.ok(style);
  assert.match(style.textContent, /html\[data-tv-pending\] ytd-rich-item-renderer:not\(\[data-tv-done\]\)/);
  assert.ok(t.doc.documentElement.hasAttribute("data-tv-pending"));
  await t.setConfig(cfg([], { enabled: false }));
  assert.ok(!t.doc.documentElement.hasAttribute("data-tv-pending"));
  t.close();
});

test("cards added later (infinite scroll, SPA render) are processed", async () => {
  const empty = "<!DOCTYPE html><html><head></head><body></body></html>";
  const t = await setup(cfg([f("surrounded")]), empty);
  t.doc.body.insertAdjacentHTML("beforeend", pageBody());
  await tick();
  assert.ok(removed(t.card(HOME.id)));
  assert.ok(!removed(t.card(SIDEBAR.id)));

  // A second page of results.
  const grid = t.doc.querySelector("ytd-rich-grid-renderer #contents");
  grid.insertAdjacentHTML(
    "beforeend",
    fixture("home-card.html").replace(/X_KKkX4HTU4/g, "MOREVIDEO01").replace(/Surrounded/g, "Gardening tips")
  );
  await tick();
  const more = t.card("MOREVIDEO01");
  assert.ok(more.hasAttribute("data-tv-done"));
  assert.ok(!removed(more));
  t.close();
});

function recycle(card, id, title, { inPlace = false } = {}) {
  for (const a of card.querySelectorAll('a[href*="/watch?v="]')) a.setAttribute("href", "/watch?v=" + id);
  const span = card.querySelector(".ytLockupMetadataViewModelTitle span");
  if (inPlace) span.firstChild.data = title; // characterData mutation
  else span.textContent = title; // childList mutation
}

test("recycled card: removed card showing a new clean video is restored", async () => {
  const t = await setup(cfg([f("surrounded")]));
  const card = t.card(HOME.id);
  assert.ok(removed(card));
  recycle(card, "NEWVIDEO001", "Bread baking basics");
  await tick();
  assert.ok(!removed(card));
  assert.equal(card.getAttribute("data-tv-key"), "NEWVIDEO001|Bread baking basics|Jubilee");
  t.close();
});

test("recycled card: clean card now showing a matching video is removed (text changed in place)", async () => {
  const t = await setup(cfg([f("spoiler")]));
  const card = t.card(SIDEBAR.id);
  assert.ok(!removed(card));
  recycle(card, "NEWVIDEO002", "Finale spoiler talk", { inPlace: true });
  await tick();
  assert.ok(removed(card));
  t.close();
});

test("live config: adding, editing and removing filters applies without reload", async () => {
  const t = await setup(cfg([]));
  const home = t.card(HOME.id);
  assert.ok(!removed(home));

  await t.setConfig(cfg([f("anti-looks")]));
  assert.ok(removed(home));

  await t.setConfig(cfg([f("anti-looks", "remove", { enabled: false })]));
  assert.ok(!removed(home));

  await t.setConfig(cfg([f("/\\bcia\\b/")]));
  assert.ok(!removed(home));
  assert.ok(removed(t.card(SIDEBAR.id)));

  await t.setConfig(cfg([]));
  assert.ok(!removed(t.card(SIDEBAR.id)));
  t.close();
});

test("master switch off restores everything and ignores new cards; on re-applies", async () => {
  const t = await setup(cfg([f("surrounded")]));
  const home = t.card(HOME.id);
  assert.ok(removed(home));

  await t.setConfig(cfg([f("surrounded")], { enabled: false }));
  assert.ok(!removed(home));
  recycle(home, "NEWVIDEO003", "Surrounded again");
  await tick();
  assert.ok(!removed(home));

  await t.setConfig(cfg([f("surrounded")], { enabled: true }));
  assert.ok(removed(home));
  t.close();
});

test("yt-navigate-finish triggers a rescan", async () => {
  const t = await setup(cfg([f("surrounded")]));
  const home = t.card(HOME.id);
  // Simulate state lost without a mutation we observe.
  home.removeAttribute("data-tv-state");
  home.removeAttribute("data-tv-key");
  home.dispatchEvent(new t.w.CustomEvent("yt-navigate-finish", { bubbles: true }));
  await tick();
  assert.ok(removed(home));
  t.close();
});

test("cover filters do nothing yet (Phase 4), and invalid regex is ignored", async () => {
  const t = await setup(cfg([f("surrounded", "reveal"), f("/(broken/")]));
  const home = t.card(HOME.id);
  assert.ok(!removed(home));
  assert.ok(home.hasAttribute("data-tv-done"));
  t.close();
});
