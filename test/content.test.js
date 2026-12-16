"use strict";
// Runs the real content scripts inside jsdom with a fake chrome.storage.
const test = require("node:test");
const { after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM, VirtualConsole } = require("jsdom");
const { fixture, pageBody, pageHtml, searchPageHtml, withNotifications, withEndWall, HOME, SIDEBAR, SEARCH, NOTIFICATION, WALL_TILE } = require("./helpers/page.js");
const { KEY, fakeChrome } = require("./helpers/chrome.js");

const SCRIPTS = ["matcher.js", "config.js", "selectors.js", "content.js"].map((f) =>
  fs.readFileSync(path.join(__dirname, "..", "extension", "src", f), "utf8")
);

// Close every jsdom window at the end, even after a failed assertion
// (the page's timers would otherwise keep node running).
const openWindows = [];
after(() => openWindows.forEach((w) => w.close()));

const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));

// `html` is the initial page; scripts run after it is parsed, then the full scan runs.
// `url` sets the page address (which decides the surface); default about:blank = "other".
async function setup(config, html = pageHtml(), url) {
  // Silent console: jsdom logs "navigation not implemented" when a test click
  // is allowed through to a link. Script errors still throw from w.eval.
  const dom = new JSDOM(html, {
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
    ...(url ? { url } : {}),
  });
  const w = dom.window;
  openWindows.push(w);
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

test("pending style only targets outermost cards, so nested lockups never stay hidden", async () => {
  const t = await setup(cfg([]));
  // The rule's selectors, without the html[data-tv-pending] prefix.
  const css = t.doc.getElementById("tubeveil-pending").textContent;
  const selector = css
    .slice(0, css.indexOf("{"))
    .split(",\n")
    .map((s) => s.trim().replace(/^html\[data-tv-pending\] /, ""))
    .join(", ");
  // After processing nothing is pending, including the lockup inside the home card.
  assert.equal(t.doc.querySelectorAll(selector).length, 0);
  assert.ok(t.doc.querySelector("ytd-rich-item-renderer yt-lockup-view-model:not([data-tv-done])"));
  // Before processing, exactly the outermost cards are pending.
  for (const el of t.doc.querySelectorAll("[data-tv-done]")) el.removeAttribute("data-tv-done");
  const pending = [...t.doc.querySelectorAll(selector)];
  const outer = t.w.TubeVeil.selectors.findCards(t.doc);
  assert.equal(pending.length, outer.length);
  assert.ok(pending.every((el, i) => el === outer[i]));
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

// ---------- Phase 4: cover + reveal ----------

const covered = (card) => card.getAttribute("data-tv-state") === "covered";
const coverMap = (card) =>
  [...card.querySelectorAll("[data-tv-cover]")].map((el) => [el.tagName.toLowerCase(), el.getAttribute("data-tv-cover")]);
const labelOf = (card) => [...card.children].find((c) => c.classList.contains("tv-label")) || null;

function reveal(pattern, cover, extra = {}) {
  return f(pattern, "reveal", { cover, ...extra });
}

function click(w, el, type = "click") {
  // Returns true if TubeVeil (or anything) cancelled the click.
  return !el.dispatchEvent(new w.MouseEvent(type, { bubbles: true, cancelable: true, button: type === "auxclick" ? 1 : 0 }));
}

test("reveal filter covers the default parts (thumbnail + title) and adds a label", async () => {
  const t = await setup(cfg([f("surrounded", "reveal")]));
  const home = t.card(HOME.id);
  assert.ok(covered(home));
  assert.deepEqual(coverMap(home), [
    ["yt-thumbnail-view-model", "thumbnail"],
    ["h3", "title"],
  ]);
  const label = labelOf(home);
  assert.ok(label);
  assert.equal(label.textContent, 'Matched "surrounded" · Unhide?');
  assert.equal(label.getAttribute("data-tv-id"), HOME.id);
  assert.ok(!covered(t.card(SIDEBAR.id)));
  assert.equal(labelOf(t.card(SIDEBAR.id)), null);
  t.close();
});

test("each part can be covered on its own, on home and sidebar", async () => {
  for (const part of ["thumbnail", "title", "channel", "meta"]) {
    const only = { thumbnail: false, title: false, channel: false, meta: false, [part]: true };
    const t = await setup(cfg([reveal("/./", only)])); // matches every video
    for (const id of [HOME.id, SIDEBAR.id]) {
      const card = t.card(id);
      const parts = new Set(coverMap(card).map(([, p]) => p));
      assert.deepEqual([...parts], [part], id + " " + part);
    }
    t.close();
  }
});

test("multiple reveal filters: parts union and every matched keyword in the label", async () => {
  const t = await setup(
    cfg([
      reveal("cia", { thumbnail: true, title: false, channel: false, meta: false }),
      reveal("ladbible", { thumbnail: false, title: false, channel: true, meta: true }, { fields: ["channel"] }),
    ])
  );
  const side = t.card(SIDEBAR.id);
  assert.deepEqual(
    coverMap(side).map(([, p]) => p).sort(),
    ["channel", "channel", "channel", "meta", "thumbnail"] // channel = avatar + name + verified tick
  );
  assert.equal(labelOf(side).textContent, 'Matched "cia", "ladbible" · Unhide?');
  t.close();
});

test("remove beats reveal: no label, no covered parts", async () => {
  const t = await setup(cfg([f("surrounded", "reveal"), f("jubilee", "remove")]));
  const home = t.card(HOME.id);
  assert.ok(removed(home));
  assert.equal(labelOf(home), null);
  assert.deepEqual(coverMap(home), []);
  t.close();
});

test("label text is plain text even for HTML-looking patterns", async () => {
  const t = await setup(cfg([f("/<img src=x onerror=alert(1)>|surrounded/", "reveal")]));
  const label = labelOf(t.card(HOME.id));
  assert.equal(label.querySelector("img"), null);
  assert.match(label.textContent, /<img src=x/);
  t.close();
});

test("shared blur strength and colour land on <html> as CSS variables", async () => {
  const t = await setup(cfg([], { style: { blurPx: 30, color: "#ff0000" } }));
  const h = t.doc.documentElement;
  assert.equal(h.style.getPropertyValue("--tv-blur"), "30px");
  assert.equal(h.style.getPropertyValue("--tv-blur-text"), "18px"); // 30 * 0.6
  assert.equal(h.style.getPropertyValue("--tv-color"), "#ff0000");
  await t.setConfig(cfg([], { style: { blurPx: 10 } }));
  assert.equal(h.style.getPropertyValue("--tv-blur-text"), "8px"); // max(8, 6)
  t.close();
});

const styleMap = (card) =>
  Object.fromEntries([...card.querySelectorAll("[data-tv-cover]")].map((el) => [el.getAttribute("data-tv-cover"), el.getAttribute("data-tv-cover-style")]));

test("each filter's style is applied per part; solid wins where filters overlap", async () => {
  const t = await setup(
    cfg([
      reveal("surrounded", { thumbnail: true, title: true, channel: false, meta: false }, { style: "blur" }),
      reveal("jubilee", { thumbnail: false, title: true, channel: false, meta: true }, { style: "solid", fields: ["channel"] }),
    ])
  );
  const home = t.card(HOME.id);
  assert.deepEqual(styleMap(home), { thumbnail: "blur", title: "solid", meta: "solid" });

  // Switching the blur filter to solid restyles live; disabling the solid one
  // turns the shared part back to blur and uncovers meta.
  await t.setConfig(
    cfg([
      reveal("surrounded", { thumbnail: true, title: true, channel: false, meta: false }, { style: "solid" }),
      reveal("jubilee", { thumbnail: false, title: true, channel: false, meta: true }, { style: "solid", fields: ["channel"], enabled: false }),
    ])
  );
  assert.deepEqual(styleMap(home), { thumbnail: "solid", title: "solid" });

  await t.setConfig(cfg([]));
  assert.equal(home.querySelector("[data-tv-cover-style]"), null, "style attributes cleaned up");
  t.close();
});

test("clicking the label unhides that video for the session", async () => {
  const t = await setup(cfg([f("/./", "reveal")]));
  const home = t.card(HOME.id);
  const cancelled = click(t.w, labelOf(home).lastChild); // click the "Unhide?" span
  assert.ok(cancelled, "label click must not reach YouTube");
  assert.ok(!covered(home));
  assert.equal(labelOf(home), null);
  assert.deepEqual(coverMap(home), []);
  assert.ok(covered(t.card(SIDEBAR.id)), "other videos stay covered");
  t.close();
});

test("Enter on a focused label unhides too", async () => {
  const t = await setup(cfg([f("surrounded", "reveal")]));
  const home = t.card(HOME.id);
  labelOf(home).dispatchEvent(new t.w.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  assert.ok(!covered(home));
  t.close();
});

function redraw(w, card, fixtureName) {
  // YouTube re-rendering the card's insides (same video): fresh nodes, our marks gone.
  const tmp = w.document.createElement("div");
  tmp.innerHTML = fixture(fixtureName);
  card.replaceChildren(...tmp.firstElementChild.childNodes);
}

test("YouTube redrawing a covered card: the cover is re-applied", async () => {
  const t = await setup(cfg([f("surrounded", "reveal")]));
  const home = t.card(HOME.id);
  redraw(t.w, home, "home-card.html");
  assert.equal(labelOf(home), null); // gone right after the redraw...
  await tick();
  assert.ok(covered(home)); // ...and back after the next frame
  assert.ok(labelOf(home));
  assert.deepEqual(coverMap(home).map(([, p]) => p), ["thumbnail", "title"]);
  t.close();
});

test("unhide survives redraw and recycling away and back", async () => {
  const t = await setup(cfg([f("surrounded", "reveal")]));
  const home = t.card(HOME.id);
  click(t.w, labelOf(home));
  redraw(t.w, home, "home-card.html");
  await tick();
  assert.ok(!covered(home));

  recycle(home, "OTHERVIDEO1", "Another Surrounded episode");
  await tick();
  assert.ok(covered(home), "a different video is still covered");
  recycle(home, HOME.id, HOME.title);
  await tick();
  assert.ok(!covered(home), "the unhidden video stays unhidden");
  t.close();
});

test("covered card: links to the video are blocked; channel, avatar and menu still work", async () => {
  const t = await setup(cfg([f("/./", "reveal")]));
  const home = t.card(HOME.id);
  const thumbLink = home.querySelector("a.ytLockupViewModelContentImage");
  const titleLink = home.querySelector("h3 a");
  assert.ok(click(t.w, thumbLink), "thumbnail link blocked");
  assert.ok(click(t.w, thumbLink.querySelector("img")), "thumbnail image blocked");
  assert.ok(click(t.w, titleLink), "title link blocked");
  assert.ok(click(t.w, thumbLink, "auxclick"), "middle-click blocked");
  assert.ok(click(t.w, home), "card background blocked");

  assert.ok(!click(t.w, home.querySelector('a[href="/@jubilee"]')), "channel link allowed");
  assert.ok(!click(t.w, home.querySelector("button")), "menu button allowed");

  // Covered channel: its controls are blocked too.
  await t.setConfig(cfg([reveal("/./", { thumbnail: true, title: true, channel: true, meta: true })]));
  assert.ok(click(t.w, home.querySelector('a[href="/@jubilee"]')), "covered channel link blocked");
  assert.ok(click(t.w, home.querySelector('[role="button"][aria-label^="Go to channel"]')), "covered avatar blocked");
  t.close();
});

test("clicks on uncovered cards are untouched", async () => {
  const t = await setup(cfg([f("cia", "reveal")]));
  const home = t.card(HOME.id);
  assert.ok(!covered(home));
  assert.ok(!click(t.w, home.querySelector("a.ytLockupViewModelContentImage")));
  t.close();
});

test("hover preview is suppressed only over covered cards", async () => {
  const t = await setup(cfg([f("surrounded", "reveal")]));
  const h = t.doc.documentElement;
  const style = t.doc.getElementById("tubeveil-preview");
  assert.match(style.textContent, /html\[data-tv-no-preview\] ytd-video-preview/);

  const over = (el) => el.dispatchEvent(new t.w.Event("pointerover", { bubbles: true }));
  over(t.card(HOME.id).querySelector("img"));
  assert.ok(h.hasAttribute("data-tv-no-preview"));
  over(t.card(SIDEBAR.id).querySelector("img"));
  assert.ok(!h.hasAttribute("data-tv-no-preview"));
  over(t.card(HOME.id));
  assert.ok(h.hasAttribute("data-tv-no-preview"));
  over(t.doc.body);
  assert.ok(!h.hasAttribute("data-tv-no-preview"));
  t.close();
});

// Records which events reach page (YouTube) listeners registered on document.
function pageListener(doc, types) {
  const seen = [];
  for (const type of types) doc.addEventListener(type, (e) => seen.push(type + ":" + (e.target.id || e.target.tagName.toLowerCase())), true);
  return seen;
}
const HOVER_TYPES = ["pointerover", "pointerenter", "pointermove", "mouseover", "mouseenter", "mousemove"];
function hover(w, el, extra = {}) {
  for (const type of HOVER_TYPES) {
    // MouseEvent stands in for PointerEvent, which jsdom lacks.
    el.dispatchEvent(new w.MouseEvent(type, { bubbles: !type.endsWith("enter"), clientX: 50, clientY: 50, ...extra }));
  }
}

test("hover events on a covered card never reach YouTube (no preview trigger)", async () => {
  const t = await setup(cfg([f("surrounded", "reveal")]));
  const seen = pageListener(t.doc, HOVER_TYPES);
  const home = t.card(HOME.id);

  hover(t.w, home.querySelector("a.ytLockupViewModelContentImage"));
  hover(t.w, home.querySelector("h3 a"));
  hover(t.w, home);
  assert.deepEqual(seen, [], "covered card hover events are stopped");

  hover(t.w, home.querySelector("button"));
  assert.equal(seen.length, HOVER_TYPES.length, "menu button still gets hover");
  seen.length = 0;
  hover(t.w, labelOf(home));
  assert.equal(seen.length, HOVER_TYPES.length, "label hover is not blocked");
  seen.length = 0;
  hover(t.w, t.card(SIDEBAR.id).querySelector("a"));
  assert.equal(seen.length, HOVER_TYPES.length, "uncovered cards untouched");
  t.close();
});

// A YouTube overlay (e.g. the hover-preview player) placed over a card but
// outside it in the DOM. elementsFromPoint is stubbed: jsdom has no layout.
function overlay(t, html, underCard) {
  const box = t.doc.createElement("div");
  box.id = "overlay";
  box.innerHTML = html;
  t.doc.body.appendChild(box);
  t.doc.elementsFromPoint = () => [box.firstElementChild, box, ...(underCard ? [underCard.querySelector("img"), underCard] : []), t.doc.body];
  return box.firstElementChild;
}

test("overlay link to the covered video is blocked (click, middle-click, hover)", async () => {
  const t = await setup(cfg([f("surrounded", "reveal")]));
  await tick(); // let the overlay-free page settle
  const home = t.card(HOME.id);
  const link = overlay(t, '<a href="/watch?v=' + HOME.id + '&pp=x"><span>preview</span></a>', home);
  const seen = pageListener(t.doc, HOVER_TYPES);

  const ev = (type) => new t.w.MouseEvent(type, { bubbles: true, cancelable: true, clientX: 50, clientY: 50 });
  assert.equal(link.firstChild.dispatchEvent(ev("click")), false, "click blocked");
  assert.equal(link.dispatchEvent(ev("auxclick")), false, "middle-click blocked");
  hover(t.w, link.firstChild);
  assert.deepEqual(seen, []);
  assert.ok(t.doc.documentElement.hasAttribute("data-tv-no-preview"));
  t.close();
});

test("overlays that are not about the covered video keep working", async () => {
  const t = await setup(cfg([f("surrounded", "reveal")]));
  const home = t.card(HOME.id);
  const ev = () => new t.w.MouseEvent("click", { bubbles: true, cancelable: true, clientX: 50, clientY: 50 });

  // A link to a different video over the covered card.
  let link = overlay(t, '<a href="/watch?v=SOMEOTHERID">x</a>', home);
  assert.equal(link.dispatchEvent(ev()), true);
  t.doc.getElementById("overlay").remove();

  // A popup menu item (not a link) over the covered card, e.g. "Not interested".
  const item = overlay(t, '<div role="menuitem">Not interested</div>', home);
  assert.equal(item.dispatchEvent(ev()), true);
  t.doc.getElementById("overlay").remove();

  // The same video's link, but no covered card underneath.
  link = overlay(t, '<a href="/watch?v=' + HOME.id + '">x</a>', null);
  assert.equal(link.dispatchEvent(ev()), true);
  t.close();
});

test("a known preview element over a covered card is treated as part of it", async () => {
  const t = await setup(cfg([f("surrounded", "reveal")]));
  const home = t.card(HOME.id);
  const preview = overlay(t, "<ytd-video-preview><div>player</div></ytd-video-preview>", home);
  const ev = new t.w.MouseEvent("click", { bubbles: true, cancelable: true, clientX: 50, clientY: 50 });
  assert.equal(preview.firstChild.dispatchEvent(ev), false);
  t.close();
});

test("config change from cover to none, and master off, strip covers and labels", async () => {
  const t = await setup(cfg([f("surrounded", "reveal")]));
  const home = t.card(HOME.id);
  await t.setConfig(cfg([f("surrounded", "reveal", { enabled: false })]));
  assert.ok(!covered(home));
  assert.equal(labelOf(home), null);
  assert.deepEqual(coverMap(home), []);

  await t.setConfig(cfg([f("surrounded", "reveal")]));
  assert.ok(covered(home));
  await t.setConfig(cfg([f("surrounded", "reveal")], { enabled: false }));
  assert.ok(!covered(home));
  assert.equal(labelOf(home), null);
  assert.deepEqual(coverMap(home), []);
  t.close();
});

test("our own DOM changes settle: no endless mutation loop on covered cards", async () => {
  const t = await setup(cfg([f("/./", "reveal")]));
  await tick();
  let mutations = 0;
  const mo = new t.w.MutationObserver((list) => (mutations += list.length));
  mo.observe(t.doc.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  await tick(200);
  mo.disconnect();
  assert.equal(mutations, 0);
  t.close();
});

test("invalid regex is ignored", async () => {
  const t = await setup(cfg([f("/(broken/", "reveal")]));
  const home = t.card(HOME.id);
  assert.ok(!covered(home));
  assert.ok(home.hasAttribute("data-tv-done"));
  t.close();
});

test("popup counts: covered and removed cards on the page in view", async () => {
  const t = await setup(cfg([f("surrounded", "reveal"), f("cia", "remove")]));
  assert.deepEqual(
    JSON.parse(JSON.stringify(await t.w.chrome._deliver({ type: "tubeveil:counts" }))),
    { covered: 1, removed: 1, enabled: true, surface: "other", surfaceOn: true, search: null }
  );
  // YouTube keeps the previous page in the DOM with `hidden`: not counted.
  t.doc.querySelector("ytd-rich-grid-renderer").setAttribute("hidden", "");
  const n = await t.w.chrome._deliver({ type: "tubeveil:counts" });
  assert.equal(n.covered, 0);
  assert.equal(n.removed, 1);
  // Other messages are ignored (no response).
  let answered = false;
  for (const l of t.w.chrome._messageListeners) l({ type: "something-else" }, {}, () => (answered = true));
  assert.equal(answered, false);
  t.close();
});

test("a label removed by the page is restored", async () => {
  const t = await setup(cfg([f("surrounded", "reveal")]));
  const home = t.card(HOME.id);
  const label = [...home.children].find((c) => c.classList.contains("tv-label"));
  label.remove();
  await tick();
  assert.ok([...home.children].some((c) => c.classList.contains("tv-label")));
  t.close();
});

// ---------- v0.2: per-surface switches ----------

const YT = "https://www.youtube.com";

test("surface switch off: cards on that page are left alone, other pages still filter", async () => {
  const filters = [f("surrounded"), f("cia officer", "reveal")];
  const off = { home: false };
  const t = await setup(cfg(filters, { surfaces: off }), pageHtml(), YT + "/");
  assert.ok(!removed(t.card(HOME.id)));
  assert.ok(!covered(t.card(SIDEBAR.id)), "whole page is off, whatever the card type");
  for (const c of t.w.TubeVeil.selectors.findCards(t.doc)) assert.ok(c.hasAttribute("data-tv-done"));
  t.close();

  const t2 = await setup(cfg(filters, { surfaces: off }), pageHtml(), YT + "/watch?v=abc");
  assert.ok(removed(t2.card(HOME.id)));
  assert.ok(covered(t2.card(SIDEBAR.id)));
  t2.close();
});

test("surface switch changes apply live", async () => {
  const filters = [f("cia officer", "reveal")];
  const t = await setup(cfg(filters), pageHtml(), YT + "/watch?v=abc");
  const side = t.card(SIDEBAR.id);
  assert.ok(covered(side));
  await t.setConfig(cfg(filters, { surfaces: { upnext: false } }));
  assert.ok(!covered(side));
  assert.equal(labelOf(side), null);
  await t.setConfig(cfg(filters));
  assert.ok(covered(side));
  t.close();
});

test("SPA navigation to a page that is switched off re-evaluates every card", async () => {
  const t = await setup(cfg([f("surrounded")], { surfaces: { subs: false } }), pageHtml(), YT + "/");
  const home = t.card(HOME.id);
  assert.ok(removed(home));
  t.w.history.pushState({}, "", "/feed/subscriptions");
  home.dispatchEvent(new t.w.CustomEvent("yt-navigate-finish", { bubbles: true }));
  await tick();
  assert.ok(!removed(home));
  t.w.history.pushState({}, "", "/");
  home.dispatchEvent(new t.w.CustomEvent("yt-navigate-finish", { bubbles: true }));
  await tick();
  assert.ok(removed(home));
  t.close();
});

test("popup counts report the page and whether its switch is on", async () => {
  const t = await setup(cfg([], { surfaces: { search: false } }), pageHtml(), YT + "/results?search_query=x");
  const n = await t.w.chrome._deliver({ type: "tubeveil:counts" });
  assert.equal(n.surface, "search");
  assert.equal(n.surfaceOn, false);
  t.close();
});

// ---------- v0.2: Shorts on the home shelf ----------

const SHORT_ID = "C-LfvNJR_Hs";
const shortCard = (t, id = SHORT_ID) =>
  t.w.TubeVeil.selectors.cardFor(t.doc.querySelector('a[href*="/shorts/' + id + '"]'));

test("Shorts: title filters cover or remove them; channel-only filters don't match", async () => {
  const t = await setup(cfg([reveal("hello world", { thumbnail: true, title: true, meta: true, channel: true })]));
  const card = shortCard(t);
  assert.ok(covered(card));
  assert.deepEqual(coverMap(card).map((x) => x[1]).sort(), ["meta", "thumbnail", "title"]);
  assert.ok(labelOf(card));
  t.close();

  const t2 = await setup(cfg([f("hello world")]));
  assert.ok(removed(shortCard(t2)));
  t2.close();

  const t3 = await setup(cfg([f("hello", "remove", { fields: ["channel"] })]));
  assert.ok(!removed(shortCard(t3)));
  t3.close();
});

test("Shorts switch off leaves Shorts alone but keeps filtering videos", async () => {
  const t = await setup(cfg([f("hello world"), f("surrounded")], { surfaces: { shorts: false } }));
  assert.ok(!removed(shortCard(t)));
  assert.ok(removed(t.card(HOME.id)));
  t.close();
});

test("covered Short: its /shorts/ links are blocked, the ⋮ menu still works", async () => {
  const t = await setup(cfg([reveal("hello world", { thumbnail: true, title: true })]));
  const card = shortCard(t);
  for (const a of card.querySelectorAll('a[href*="/shorts/"]')) {
    assert.ok(click(t.w, a), "click blocked: " + a.className);
    assert.ok(click(t.w, a, "auxclick"), "middle-click blocked");
  }
  const menu = card.querySelector('button[aria-label="More actions"]');
  assert.ok(!click(t.w, menu));
  // Unhide works the same as for videos.
  click(t.w, labelOf(card));
  await tick();
  assert.ok(!covered(card));
  t.close();
});

// ---------- v0.2: search pages ----------
// Search result cards use the home card fixture: the logic doesn't depend on
// the card type.

const searchUrl = (q) => YT + "/results?search_query=" + encodeURIComponent(q);

// A page of home cards with the given titles (ids V0000000000, V0000000001, ...).
function resultsPage(titles) {
  const base = fixture("home-card.html");
  const cards = titles
    .map((title, i) => base.split(HOME.id).join(vid(i)).split(HOME.title).join(title))
    .join("");
  return "<!DOCTYPE html><html><head></head><body><ytd-rich-grid-renderer><div id=\"contents\">" + cards + "</div></ytd-rich-grid-renderer></body></html>";
}
const vid = (i) => "V" + String(i).padStart(10, "0");

test("search: a filter matching the query is paused; other filters still apply", async () => {
  const t = await setup(cfg([f("surrounded"), f("cia officer")]), pageHtml(), searchUrl("Surrounded jubilee"));
  assert.ok(!removed(t.card(HOME.id)));
  assert.ok(removed(t.card(SIDEBAR.id)));
  t.close();
});

test("search: a remove filter sharing a word with the query covers instead", async () => {
  const t = await setup(cfg([f("anti-looksmaxxers")]), pageHtml(), searchUrl("anti looksmaxxing"));
  const home = t.card(HOME.id);
  assert.ok(covered(home));
  assert.deepEqual(coverMap(home).map((x) => x[1]).sort(), ["thumbnail", "title"]);
  assert.match(labelOf(home).textContent, /"anti-looksmaxxers" \(covered, not removed, because of this search\)/);
  t.close();
});

test("search: a remove filter hiding more than half the results covers instead", async () => {
  const titles = ["Elden Ring Nightreign tips", "ELDEN RING nightreign boss", "Nightreign Elden Ring duo", "Elden Ring Nightreign review", "Nightreign trailer", "Nightreign lore"];
  const t = await setup(cfg([f("elden ring"), f("lore")]), resultsPage(titles), searchUrl("nightreign"));
  for (let i = 0; i < 4; i++) assert.ok(covered(t.card(vid(i))), "result " + i);
  assert.ok(!covered(t.card(vid(4))) && !removed(t.card(vid(4))));
  assert.ok(removed(t.card(vid(5))), "1 of 6 is not too broad");
  const n = await t.w.chrome._deliver({ type: "tubeveil:counts" });
  assert.deepEqual(JSON.parse(JSON.stringify(n.search)), { query: "nightreign", paused: [], softened: ["elden ring"] });
  t.close();
});

test("search: too-broad check needs a few results, and half is not more than half", async () => {
  const few = await setup(cfg([f("elden ring")]), resultsPage(["Elden Ring a", "Elden Ring b", "other"]), searchUrl("nightreign"));
  assert.ok(removed(few.card(vid(0))), "only 3 results: no too-broad check");
  few.close();
  const half = await setup(cfg([f("elden ring")]), resultsPage(["Elden Ring a", "Elden Ring b", "x", "y"]), searchUrl("nightreign"));
  assert.ok(removed(half.card(vid(0))));
  half.close();
});

test("search: results loaded later can make a filter too broad, without flashing removed", async () => {
  const t = await setup(cfg([f("elden ring")]), resultsPage(["Elden Ring a", "x", "y", "z"]), searchUrl("nightreign"));
  assert.ok(removed(t.card(vid(0))));
  const more = resultsPage(["Elden Ring b", "Elden Ring c", "Elden Ring d", "Elden Ring e"]).replace(/V00000000/g, "W00000000");
  const inner = /<div id="contents">([\s\S]*)<\/div><\/ytd-rich-grid-renderer>/.exec(more)[1];
  t.doc.querySelector("#contents").insertAdjacentHTML("beforeend", inner);
  await tick();
  assert.ok(covered(t.card(vid(0))), "earlier result switches to covered");
  for (let i = 0; i < 4; i++) assert.ok(covered(t.card("W000000000" + i)), "new result " + i);
  assert.equal(t.doc.querySelectorAll('[data-tv-state="removed"]').length, 0);
  t.close();
});

test("search: 'always' filters are never paused or softened", async () => {
  const titles = ["Elden Ring a", "Elden Ring b", "Elden Ring c", "x"];
  const t = await setup(cfg([f("elden ring", "remove", { search: "always" })]), resultsPage(titles), searchUrl("elden ring"));
  for (let i = 0; i < 3; i++) assert.ok(removed(t.card(vid(i))));
  t.close();
});

test("search: a new query re-evaluates and forgets too-broad filters; leaving search restores normal rules", async () => {
  const titles = ["Elden Ring a", "Elden Ring b", "Elden Ring c", "x"];
  const t = await setup(cfg([f("elden ring")]), resultsPage(titles), searchUrl("elden ring"));
  const first = t.card(vid(0));
  assert.ok(!removed(first) && !covered(first), "paused");
  const nav = async (url) => {
    t.w.history.pushState({}, "", url);
    t.doc.dispatchEvent(new t.w.CustomEvent("yt-navigate-finish", { bubbles: true }));
    await tick();
  };
  await nav(searchUrl("nightreign"));
  assert.ok(covered(first), "too broad for this query");
  await nav(YT + "/");
  assert.ok(removed(first), "home: removed as usual");
  t.close();
});

test("search: switching Search results off leaves results alone", async () => {
  const t = await setup(cfg([f("surrounded")], { surfaces: { search: false } }), pageHtml(), searchUrl("x"));
  assert.ok(!removed(t.card(HOME.id)));
  t.close();
});

// ---------- v0.2: real search result fixtures ----------

test("search fixtures: video result and Shorts are removed or covered", async () => {
  const t = await setup(cfg([f("kasidid2"), f("#touhou", "reveal")]), searchPageHtml(), searchUrl("touhou music"));
  assert.ok(removed(t.card(SEARCH.id)), "unrelated to the query: removed as usual");
  const short = shortCard(t, "elA27qWBd-0");
  assert.ok(covered(short), "'#touhou' shares 'touhou' with the query, but it is a reveal filter: unchanged");
  assert.ok(labelOf(short));
  t.close();
});

test("search fixtures: a filter matching 5 of the 6 real results covers instead of removing", async () => {
  const t = await setup(cfg([f("bad apple!!")]), searchPageHtml(), searchUrl("touhou music"));
  assert.ok(covered(t.card(SEARCH.id)));
  assert.equal(t.doc.querySelectorAll('[data-tv-state="removed"]').length, 0);
  t.close();
});

test("search fixtures: covered video result blocks its links, channel link still works", async () => {
  const t = await setup(cfg([reveal("bad apple", { thumbnail: true, title: true })]), searchPageHtml(), searchUrl("x"));
  const card = t.card(SEARCH.id);
  assert.ok(covered(card));
  assert.deepEqual(coverMap(card).map((x) => x[1]).sort(), ["thumbnail", "title", "title", "title"]); // title, snippet, description
  for (const a of card.querySelectorAll('a[href*="/watch?v="]')) assert.ok(click(t.w, a), "blocked: " + (a.id || a.className));
  const channel = card.querySelector('#channel-info ytd-channel-name a[href="/@kasidid2"]');
  assert.ok(!click(t.w, channel), "channel link works");
  t.close();
});

test("search fixtures: query matching the result pauses the filter", async () => {
  const t = await setup(cfg([f("bad apple")]), searchPageHtml(), searchUrl("bad apple"));
  assert.ok(!removed(t.card(SEARCH.id)));
  assert.ok(!removed(shortCard(t, "elA27qWBd-0")));
  t.close();
});

test("search: a new query doesn't touch the old results until YouTube finishes navigating", async () => {
  // YouTube changes the address at once, but the old results stay on screen
  // (and the page keeps changing: spinner, progress bar) until the new ones load.
  const titles = ["Doomsday a", "Doomsday b", "Doomsday c", "x"];
  const t = await setup(cfg([f("doomsday")]), resultsPage(titles), searchUrl("doomsday"));
  const first = t.card(vid(0));
  assert.ok(!removed(first) && !covered(first), "paused while searching for it");

  t.w.history.pushState({}, "", searchUrl("avengers"));
  t.doc.body.insertAdjacentHTML("beforeend", "<div id=\"spinner\"></div>"); // unrelated mutation
  first.setAttribute("href", "x"); // and one inside a card
  await tick();
  assert.ok(!removed(first) && !covered(first), "old results keep the old query's state");
  const n = await t.w.chrome._deliver({ type: "tubeveil:counts" });
  assert.equal(n.search.query, "doomsday", "popup describes the results on screen");

  t.doc.dispatchEvent(new t.w.CustomEvent("yt-navigate-finish", { bubbles: true }));
  await tick();
  assert.ok(covered(first), "too broad for the new query");
  t.close();
});

// ---------- v0.2: search watch card ----------

const panelCards = (t) => {
  const panel = t.doc.querySelector("ytd-universal-watch-card-renderer");
  return t.w.TubeVeil.selectors.findCards(panel);
};

test("watch card: a filter covers the header, hero and matching listed videos", async () => {
  const t = await setup(cfg([reveal("doomsday", { thumbnail: true, title: true })]), searchPageHtml({ watchCard: true }), searchUrl("avengers"));
  const cards = panelCards(t);
  assert.equal(cards.length, 7);
  for (const c of cards) assert.ok(covered(c), c.tagName);
  const [header, hero] = cards;
  assert.deepEqual(coverMap(header), [["ytd-channel-name", "title"]]);
  assert.ok(coverMap(hero).some(([, part]) => part === "thumbnail"));
  t.close();
});

test("watch card: 'Play trailer' is blocked even when the image isn't covered", async () => {
  const t = await setup(cfg([reveal("doomsday", { title: true })]), searchPageHtml({ watchCard: true }), searchUrl("avengers"));
  const hero = panelCards(t)[1];
  assert.ok(covered(hero));
  for (const b of hero.querySelectorAll("#call-to-action-button button, #call-to-action-button tp-yt-paper-button")) {
    assert.ok(click(t.w, b), "blocked");
  }
  assert.ok(click(t.w, hero.querySelector("#hero-image")), "hero image blocked");
  t.close();
});

test("watch card: unhiding the header also unhides the hero (same video)", async () => {
  const t = await setup(cfg([reveal("doomsday")]), searchPageHtml({ watchCard: true }), searchUrl("avengers"));
  const [header, hero] = panelCards(t);
  click(t.w, labelOf(header));
  await tick();
  assert.ok(!covered(header));
  assert.ok(!covered(hero));
  assert.ok(covered(panelCards(t)[2]), "listed videos are other videos");
  t.close();
});

test("watch card: not counted in the too-broad check", async () => {
  // 'doomsday' matches all 7 panel cards but none of the 6 main results:
  // removed as usual, not softened.
  const t = await setup(cfg([f("doomsday")]), searchPageHtml({ watchCard: true }), searchUrl("avengers"));
  for (const c of panelCards(t)) assert.ok(removed(c), c.tagName);
  const n = await t.w.chrome._deliver({ type: "tubeveil:counts" });
  assert.deepEqual(JSON.parse(JSON.stringify(n.search.softened)), []);
  t.close();
});

test("search result with an AI Summary box: covered with the title, expand button blocked", async () => {
  const html = "<!DOCTYPE html><html><head></head><body>" + fixture("search-video-summary.html") + "</body></html>";
  const t = await setup(cfg([reveal("doomsday", { thumbnail: true, title: true })]), html, searchUrl("avengers"));
  const card = t.doc.querySelector("ytd-video-renderer");
  assert.ok(covered(card));
  const box = card.querySelector("ytd-expandable-metadata-renderer");
  assert.equal(box.getAttribute("data-tv-cover"), "title");
  assert.ok(click(t.w, box.querySelector('button[aria-label="More"]')), "can't expand the summary");
  t.close();

  // Title not covered: the summary is shown and works as normal.
  const t2 = await setup(cfg([reveal("doomsday", { thumbnail: true, title: false })]), html, searchUrl("avengers"));
  const box2 = t2.doc.querySelector("ytd-expandable-metadata-renderer");
  assert.ok(!box2.hasAttribute("data-tv-cover"));
  assert.ok(!click(t2.w, box2.querySelector('button[aria-label="More"]')));
  t2.close();
});

test("bell menu items are filtered whatever page is behind them, and not counted", async () => {
  // Search page with search filtering off, searching for the filter's own keyword.
  const filters = [f("wasted an hour", "reveal")];
  const t = await setup(
    cfg(filters, { surfaces: { search: false } }),
    withNotifications(searchPageHtml()),
    YT + "/results?search_query=wasted+an+hour"
  );
  const item = t.card(NOTIFICATION.id);
  assert.equal(item.tagName.toLowerCase(), "ytd-notification-renderer");
  assert.equal(item.getAttribute("data-tv-state"), "covered");
  assert.equal(item.querySelector(".message").getAttribute("data-tv-cover"), "title");
  // Opening the video is blocked; the ⋮ menu still works.
  assert.ok(click(t.w, item.querySelector(".message span")), "message click blocked");
  assert.ok(!click(t.w, item.querySelector("#menu button")), "menu allowed");
  const n = await t.w.chrome._deliver({ type: "tubeveil:counts" });
  assert.equal(n.covered, 0);
  t.close();

  const r = await setup(cfg([f("penguinz0", "remove", { fields: ["channel"] })]), withNotifications(pageHtml()), YT + "/");
  assert.ok(removed(r.card(NOTIFICATION.id)));
  r.close();
});

test("player end wall: tiles covered or removed on the watch page, clicks blocked, not counted", async () => {
  const t = await setup(cfg([f("dune", "reveal", { style: "solid" }), f("cunk on cinema")]), withEndWall(pageHtml()), YT + "/watch?v=abc");
  const tile = t.card(WALL_TILE.id);
  assert.equal(tile.getAttribute("data-tv-area"), "player");
  assert.equal(tile.getAttribute("data-tv-state"), "covered");
  assert.equal(tile.querySelector(".ytp-modern-videowall-still-info-title").getAttribute("data-tv-cover"), "title");
  assert.ok(removed(t.card("Dw49GLn1Zxo")));
  assert.ok(click(t.w, tile.querySelector(".ytp-modern-videowall-still-info")), "tile click blocked");
  const n = await t.w.chrome._deliver({ type: "tubeveil:counts" });
  assert.deepEqual([n.covered, n.removed], [0, 0]);
  // Follows the Up next switch.
  await t.setConfig(cfg([f("dune", "reveal")], { surfaces: { upnext: false } }));
  assert.ok(!tile.hasAttribute("data-tv-state"));
  t.close();
});

test("player tiles keep YouTube's own positioning; other cards don't get the marker", async () => {
  const html = withEndWall(pageHtml()).replace(
    "<div class=\"ytp-fullscreen-grid-stills-container\">",
    "<style>.ytp-modern-videowall-still, .ytp-modern-videowall-still-image { position: absolute; }</style><div class=\"ytp-fullscreen-grid-stills-container\">"
  );
  const t = await setup(cfg([f("dune", "reveal", { style: "solid" }), f("surrounded", "reveal")]), html, YT + "/watch?v=abc");
  const tile = t.card(WALL_TILE.id);
  assert.ok(tile.hasAttribute("data-tv-positioned"));
  assert.ok(tile.querySelector(".ytp-modern-videowall-still-image").hasAttribute("data-tv-positioned"));
  assert.ok(!tile.querySelector(".ytp-modern-videowall-still-info-title").hasAttribute("data-tv-positioned"));
  assert.equal(t.doc.querySelectorAll("ytd-rich-item-renderer [data-tv-positioned], ytd-rich-item-renderer[data-tv-positioned]").length, 0);
  // Unhide/uncover clears the marker.
  await t.setConfig(cfg([]));
  assert.equal(t.doc.querySelectorAll("[data-tv-positioned]").length, 0);
  t.close();
});

test("end-screen element and autoplay countdown: covered, positioned by the player, clicks blocked", async () => {
  const t = await setup(cfg([f("marcos ceifeiro", "reveal", { style: "solid" }), f("aztecross", "remove", { fields: ["channel"] })]), withEndWall(pageHtml()), YT + "/watch?v=abc");
  const ce = t.card("IACptoEoVko");
  assert.ok(ce.classList.contains("ytp-ce-element"));
  assert.equal(ce.getAttribute("data-tv-state"), "covered");
  assert.ok(click(t.w, ce.querySelector(".ytp-ce-video-duration")), "click blocked");
  assert.ok(removed(t.card("yllmbotPAXA")));
  t.close();
});

// A watch page whose player holds the autoplay overlay (counting down or not).
function autoplayPage(name) {
  return pageHtml().replace("</body>", "<ytd-player><div id='movie_player'>" + fixture(name) + "</div></ytd-player></body>");
}
function countCancels(t) {
  const button = t.doc.querySelector(".ytp-autonav-endscreen-upnext-cancel-button");
  const n = { clicks: 0 };
  button.addEventListener("click", () => n.clicks++);
  return n;
}

test("autoplay into a filtered video is cancelled once the countdown starts, once", async () => {
  const t = await setup(cfg([f("ezra klein", "reveal")]), autoplayPage("endscreen-autonav-hidden.html"), YT + "/watch?v=abc");
  const n = countCancels(t);
  assert.equal(t.card("IFFUOrW30rc").getAttribute("data-tv-state"), "covered");
  assert.equal(n.clicks, 0, "not counting down: nothing to cancel");
  // The countdown starts: YouTube rewrites the header.
  const header = t.doc.querySelector(".ytp-autonav-endscreen-upnext-header");
  header.innerHTML = 'Up next in <span class="ytp-autonav-endscreen-upnext-header-countdown-number">8</span>';
  await tick();
  assert.equal(n.clicks, 1);
  header.querySelector("span").textContent = "7";
  await tick();
  assert.equal(n.clicks, 1, "one click per countdown");
  t.close();
});

test("autoplay into an unfiltered or unhidden video is left alone", async () => {
  const t = await setup(cfg([f("something else", "reveal")]), autoplayPage("endscreen-autonav-full.html"), YT + "/watch?v=abc");
  const n = countCancels(t);
  t.card("IFFUOrW30rc").querySelector(".ytp-autonav-endscreen-upnext-header-countdown-number").textContent = "7";
  await tick();
  assert.equal(n.clicks, 0);
  t.close();

  const r = await setup(cfg([f("ezra klein", "remove")]), autoplayPage("endscreen-autonav-full.html"), YT + "/watch?v=abc");
  assert.ok(removed(r.card("IFFUOrW30rc")), "remove filter: cancelled at startup too");
  r.close();
});

test("Unhide works when YouTube stacks a transparent link over the label (end-screen element)", async () => {
  const t = await setup(cfg([f("marcos ceifeiro", "reveal")]), withEndWall(pageHtml()), YT + "/watch?v=abc");
  const ce = t.card("IACptoEoVko");
  const overlay = ce.querySelector("a.ytp-ce-covering-overlay");
  const label = ce.querySelector(".tv-label");
  t.doc.elementsFromPoint = () => [overlay, label.firstChild, label, ce, t.doc.body];
  const ev = new t.w.MouseEvent("click", { bubbles: true, cancelable: true, clientX: 30, clientY: 280 });
  assert.equal(overlay.dispatchEvent(ev), false, "the link itself never opens");
  await tick();
  assert.ok(!ce.hasAttribute("data-tv-state"), "unhidden");
  // Without a label under the pointer, the overlay click is just blocked.
  const other = await setup(cfg([f("marcos ceifeiro", "reveal")]), withEndWall(pageHtml()), YT + "/watch?v=abc");
  const ce2 = other.card("IACptoEoVko");
  other.doc.elementsFromPoint = () => [ce2.querySelector("a"), ce2, other.doc.body];
  assert.ok(click(other.w, ce2.querySelector("a")));
  await tick();
  assert.equal(ce2.getAttribute("data-tv-state"), "covered");
  t.close();
  other.close();
});

test("search: the artist card's videos don't make an unrelated Remove filter 'too broad'", async () => {
  const html = searchPageHtml().replace("</div></ytd-item-section-renderer>", fixture("search-official-card.html") + "</div></ytd-item-section-renderer>");
  const t = await setup(cfg([f("taylor swift - ")]), html, YT + "/results?search_query=pop+music");
  const artistVideo = t.card("e-ORhEE9VVg"); // "Taylor Swift - Blank Space"
  assert.ok(removed(artistVideo), "removed, not softened to a cover");
  t.close();
});

test("covered playlist: playlist links blocked, channel link works, Unhide works", async () => {
  const grid = '<ytd-rich-grid-renderer><div id="contents">';
  const html = pageHtml().replace(grid, grid + fixture("music-playlist.html"));
  const t = await setup(cfg([f("pop before", "reveal")]), html, YT + "/");
  const card = t.w.TubeVeil.selectors.cardFor(t.doc.querySelector('a[href*="/playlist?list=RDCLAK5"]'));
  assert.equal(card.getAttribute("data-tv-state"), "covered");
  for (const a of card.querySelectorAll('a[href*="/playlist?list="]')) assert.ok(click(t.w, a), "blocked: " + a.textContent.trim());
  assert.ok(!click(t.w, card.querySelector('a[href="/music"]')), "channel link works");
  card.querySelector(".tv-label").click();
  await tick();
  assert.ok(!card.hasAttribute("data-tv-state"), "unhidden");
  t.close();
});
