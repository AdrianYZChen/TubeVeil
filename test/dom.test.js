"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const { findCards, cardFor, extractVideo, findParts } = require("../extension/src/selectors.js");

function fixture(name) {
  return fs.readFileSync(path.join(__dirname, "fixtures", name), "utf8");
}

// Rebuild the page context each fixture lives in, so ancestor-based card
// selectors (e.g. the sidebar one) are exercised as they are on YouTube.
function buildPage() {
  const html =
    "<!DOCTYPE html><html><body>" +
    '<ytd-rich-grid-renderer><div id="contents">' +
    fixture("home-card.html") +
    fixture("home-shorts-shelf.html") +
    fixture("home-ad-card.html") +
    "</div></ytd-rich-grid-renderer>" +
    '<ytd-watch-next-secondary-results-renderer><div id="items"><ytd-item-section-renderer><div id="contents">' +
    fixture("sidebar-card.html") +
    "</div></ytd-item-section-renderer></div></ytd-watch-next-secondary-results-renderer>" +
    "</body></html>";
  return new JSDOM(html).window.document;
}

const text = (el) => el.textContent.replace(/\s+/g, " ").trim();

const HOME = {
  id: "X_KKkX4HTU4",
  title: "Clavicular vs 20 Anti-LooksMaxxers | Surrounded",
  channel: "Jubilee",
};
const SIDEBAR = {
  id: "BXtDH2IXKY8",
  title: "We Asked a CIA Officer 24 Tough Questions | Honesty Box",
  channel: "LADbible Stories",
};

function videoCards(doc) {
  return findCards(doc.body)
    .map((card) => ({ card, video: extractVideo(card) }))
    .filter((x) => x.video);
}

test("findCards finds home items (incl. Shorts and ad) and the sidebar lockup, without nesting", () => {
  const doc = buildPage();
  const cards = findCards(doc.body);
  const tags = cards.map((c) => c.tagName.toLowerCase());
  // 1 home card + 5 Shorts items + 1 ad = 7 rich items; 1 sidebar lockup.
  assert.equal(tags.filter((t) => t === "ytd-rich-item-renderer").length, 7);
  assert.equal(tags.filter((t) => t === "yt-lockup-view-model").length, 1);
  // The lockup inside the home card is not reported as its own card.
  for (const c of cards) assert.equal(c.parentElement.closest("ytd-rich-item-renderer"), null);
});

test("only the two real videos yield a video; Shorts and ads are skipped", () => {
  const doc = buildPage();
  assert.deepEqual(videoCards(doc).map((x) => x.video), [HOME, SIDEBAR]);
});

test("home card extracts id, title and channel", () => {
  const doc = new JSDOM(fixture("home-card.html")).window.document;
  const [card] = findCards(doc.body);
  assert.deepEqual(extractVideo(card), HOME);
});

test("sidebar card extracts id, title and channel", () => {
  const doc = buildPage();
  const card = doc.querySelector("ytd-watch-next-secondary-results-renderer yt-lockup-view-model");
  assert.deepEqual(extractVideo(card), SIDEBAR);
});

test("Shorts shelf items have no watch link and are skipped", () => {
  const doc = new JSDOM(fixture("home-shorts-shelf.html")).window.document;
  const cards = findCards(doc.body);
  assert.equal(cards.length, 5);
  for (const c of cards) assert.equal(extractVideo(c), null);
});

test("ad card is skipped even if it gains a watch link", () => {
  const doc = new JSDOM(fixture("home-ad-card.html")).window.document;
  const [card] = findCards(doc.body);
  assert.equal(extractVideo(card), null);
  const a = doc.createElement("a");
  a.setAttribute("href", "/watch?v=abcdefghijk");
  card.appendChild(a);
  assert.equal(extractVideo(card), null);
});

for (const [name, expected] of [["home", HOME], ["sidebar", SIDEBAR]]) {
  test(name + " card: every part selector finds its node", () => {
    const doc = buildPage();
    const { card } = videoCards(doc).find((x) => x.video.id === expected.id);
    const parts = findParts(card);

    assert.equal(parts.thumbnail.length, 1);
    assert.equal(parts.thumbnail[0].tagName.toLowerCase(), "yt-thumbnail-view-model");
    assert.ok(parts.thumbnail[0].querySelector("img"));

    assert.equal(parts.title.length, 1);
    assert.equal(parts.title[0].tagName.toLowerCase(), "h3");
    assert.equal(text(parts.title[0]), expected.title);

    // Channel = avatar + name.
    assert.equal(parts.channel.length, 2);
    assert.equal(parts.channel[0].tagName.toLowerCase(), "yt-decorated-avatar-view-model");
    assert.equal(text(parts.channel[1]), expected.channel);

    // Meta = views and date, never the channel name or title.
    assert.ok(parts.meta.length >= 1);
    const metaText = parts.meta.map(text).join(" ");
    assert.match(metaText, /\d.*ago/);
    assert.ok(!metaText.includes(expected.channel));

    // No part overlaps another.
    const all = Object.values(parts).flat();
    for (const a of all) for (const b of all) if (a !== b) assert.ok(!a.contains(b));
  });
}

test("meta part texts match the fixtures exactly", () => {
  const doc = buildPage();
  const byId = Object.fromEntries(videoCards(doc).map((x) => [x.video.id, findParts(x.card).meta.map(text)]));
  assert.deepEqual(byId[HOME.id], ["2.5M", "1d ago"]);
  assert.deepEqual(byId[SIDEBAR.id], ["28M 1y ago"]);
});

test("cardFor maps an inner node back to its outermost card", () => {
  const doc = buildPage();
  const img = doc.querySelector("ytd-rich-item-renderer yt-thumbnail-view-model img");
  assert.equal(cardFor(img).tagName.toLowerCase(), "ytd-rich-item-renderer");
  const sideTitle = doc.querySelector("ytd-watch-next-secondary-results-renderer h3");
  assert.equal(cardFor(sideTitle).tagName.toLowerCase(), "yt-lockup-view-model");
  assert.equal(cardFor(doc.body), null);
});

test("title falls back to the title attribute, then aria-label", () => {
  const doc = new JSDOM(fixture("home-card.html")).window.document;
  const [card] = findCards(doc.body);
  card.querySelector(".ytLockupMetadataViewModelTitle span").textContent = "";
  assert.equal(extractVideo(card).title, HOME.title); // from h3[title]
  card.querySelector("h3").removeAttribute("title");
  assert.match(extractVideo(card).title, /^Clavicular vs 20 Anti-LooksMaxxers \| Surrounded/); // aria-label
});

test("channel falls back to an empty string", () => {
  const doc = new JSDOM(fixture("sidebar-card.html")).window.document;
  const card = doc.querySelector("yt-lockup-view-model");
  doc.querySelector("yt-content-metadata-view-model").remove();
  assert.equal(extractVideo(card).channel, "");
});

test("recycled card: extractVideo reflects the new video", () => {
  const doc = new JSDOM(fixture("home-card.html")).window.document;
  const [card] = findCards(doc.body);
  for (const a of card.querySelectorAll('a[href*="/watch?v="]')) a.setAttribute("href", "/watch?v=NEWVIDEO123");
  card.querySelector(".ytLockupMetadataViewModelTitle span").textContent = "A different video";
  assert.deepEqual(extractVideo(card), { id: "NEWVIDEO123", title: "A different video", channel: "Jubilee" });
});
