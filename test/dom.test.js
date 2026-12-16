"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const { findCards, cardFor, extractVideo, findParts, surfaceFor, videoIdFromHref } = require("../extension/src/selectors.js");
const { fixture, pageHtml, searchPageHtml, HOME, SIDEBAR, SEARCH } = require("./helpers/page.js");

function buildPage() {
  return new JSDOM(pageHtml()).window.document;
}

const text = (el) => el.textContent.replace(/\s+/g, " ").trim();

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

test("the two videos and five Shorts yield a video; the ad is skipped", () => {
  const doc = buildPage();
  const videos = videoCards(doc).map((x) => x.video);
  assert.equal(videos.length, 7);
  assert.deepEqual(videos.filter((v) => v.kind === "video"), [HOME, SIDEBAR]);
  assert.equal(videos.filter((v) => v.kind === "short").length, 5);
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

test("Shorts shelf items: id from /shorts/ID, title from the h3, no channel", () => {
  const doc = new JSDOM(fixture("home-shorts-shelf.html")).window.document;
  const cards = findCards(doc.body);
  assert.equal(cards.length, 5);
  assert.deepEqual(extractVideo(cards[0]), {
    id: "C-LfvNJR_Hs",
    title: '"Hello World" is Not the Same Anymore…',
    channel: "",
    kind: "short",
  });
  for (const c of cards) {
    const v = extractVideo(c);
    assert.match(v.id, /^[\w-]{11}$/);
    assert.ok(v.title.length > 0);
  }
  // Falls back to the link's title attribute when the h3 has no text.
  const h3 = cards[1].querySelector("h3");
  const want = h3.querySelector("a[title]").getAttribute("title");
  h3.querySelector("span").textContent = "";
  assert.equal(extractVideo(cards[1]).title, want);
});

test("Shorts parts: thumbnail, title and view count; no channel", () => {
  const doc = new JSDOM(fixture("home-shorts-shelf.html")).window.document;
  const parts = findParts(findCards(doc.body)[0]);
  assert.equal(parts.thumbnail.length, 1);
  assert.equal(parts.thumbnail[0].tagName.toLowerCase(), "yt-thumbnail-view-model");
  assert.equal(parts.title.length, 1);
  assert.equal(parts.title[0].tagName.toLowerCase(), "h3");
  assert.equal(parts.channel.length, 0);
  assert.equal(parts.meta.length, 1);
  assert.equal(text(parts.meta[0]), "103K views");
});

test("videoIdFromHref reads watch and Shorts links only", () => {
  assert.equal(videoIdFromHref("/watch?v=abc_DEF-123&t=4"), "abc_DEF-123");
  assert.equal(videoIdFromHref("https://www.youtube.com/shorts/C-LfvNJR_Hs"), "C-LfvNJR_Hs");
  assert.equal(videoIdFromHref("/shorts/"), null);
  assert.equal(videoIdFromHref("/@chan?v=x"), null);
  assert.equal(videoIdFromHref("/feed/subscriptions"), null);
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

    // Channel = avatar + name + verified tick.
    assert.equal(parts.channel.length, 3);
    assert.equal(parts.channel[0].tagName.toLowerCase(), "yt-decorated-avatar-view-model");
    assert.equal(text(parts.channel[1]), expected.channel);
    assert.equal(parts.channel[2].getAttribute("aria-label"), "Verified");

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
  const byId = Object.fromEntries(
    videoCards(doc).map((x) => [x.video.id, findParts(x.card).meta.map(text).filter(Boolean)])
  );
  assert.deepEqual(byId[HOME.id], ["2.5M", "1d ago"]);
  assert.deepEqual(byId[SIDEBAR.id], ["28M 1y ago"]);
});

test("home meta also covers the ▷ icon and every · separator on the channel row", () => {
  const doc = buildPage();
  const { card } = videoCards(doc).find((x) => x.video.id === HOME.id);
  const meta = findParts(card).meta;
  const row = card.querySelector(".ytContentMetadataViewModelMetadataRow");
  for (const el of row.querySelectorAll(".ytContentMetadataViewModelDelimiter, .ytContentMetadataViewModelLeadingIcon")) {
    assert.ok(meta.includes(el));
  }
  // Every child of the row is covered by either channel or meta.
  const parts = findParts(card);
  const coveredEls = [...parts.channel, ...parts.meta];
  for (const child of row.children) assert.ok(coveredEls.includes(child), child.className);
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
  assert.deepEqual(extractVideo(card), { id: "NEWVIDEO123", title: "A different video", channel: "Jubilee", kind: "video" });
});

test("surfaceFor tells pages apart by address", () => {
  const cases = {
    "https://www.youtube.com/": "home",
    "https://www.youtube.com/?bp=x": "home",
    "https://www.youtube.com/watch?v=abc&list=PL1": "upnext",
    "https://www.youtube.com/results?search_query=elden+ring": "search",
    "https://www.youtube.com/feed/subscriptions": "subs",
    "https://www.youtube.com/@Jubilee/videos": "subs",
    "https://www.youtube.com/channel/UC123": "subs",
    "https://www.youtube.com/c/foo": "subs",
    "https://www.youtube.com/user/foo/videos": "subs",
    "https://www.youtube.com/feed/history": "other",
    "https://www.youtube.com/shorts/abc": "other",
    "https://www.youtube.com/watchlater": "other",
    "about:blank": "other",
    "not a url :::": "other",
  };
  for (const [url, want] of Object.entries(cases)) assert.equal(surfaceFor(url), want, url);
});

// ---------- v0.2: search results ----------

test("search page: one video result and five Shorts, no nesting", () => {
  const doc = new JSDOM(searchPageHtml()).window.document;
  const cards = findCards(doc.body);
  assert.equal(cards.length, 6);
  const videos = cards.map(extractVideo);
  assert.deepEqual(videos[0], SEARCH);
  assert.equal(cards[0].tagName.toLowerCase(), "ytd-video-renderer");
  const shorts = videos.slice(1);
  assert.ok(shorts.every((v) => v.kind === "short" && v.channel === ""));
  assert.deepEqual(shorts[0], { id: "elA27qWBd-0", title: "Bad Apple! #touhou #anime", channel: "", kind: "short" });
  // Shorts cards are the grid item wrappers, so a removed one leaves no gap.
  for (const c of cards.slice(1)) assert.ok(c.classList.contains("ytGridShelfViewModelGridShelfItem"));
  // cardFor from deep inside a Short finds the wrapper.
  const inner = cards[1].querySelector("h3 span");
  assert.equal(cardFor(inner), cards[1]);
});

test("search video result: every part selector finds its node", () => {
  const doc = new JSDOM(searchPageHtml()).window.document;
  const card = findCards(doc.body)[0];
  const parts = findParts(card);
  assert.deepEqual(parts.thumbnail.map((e) => e.tagName.toLowerCase()), ["ytd-thumbnail"]);
  assert.equal(parts.title.length, 3);
  assert.equal(parts.title[0].id, "video-title");
  assert.ok(parts.title[1].classList.contains("metadata-snippet-container"));
  assert.equal(parts.title[2].id, "description-text"); // empty and hidden here; covered in case it shows
  // Both channel-name copies (one is hidden by YouTube) plus the avatar link.
  assert.deepEqual(parts.channel.map((e) => e.tagName.toLowerCase()).sort(), ["a", "ytd-channel-name", "ytd-channel-name"]);
  assert.equal(parts.channel.find((e) => e.tagName === "A").getAttribute("href"), "/@kasidid2");
  assert.equal(parts.meta.length, 1);
  assert.match(text(parts.meta[0]), /147M 17y ago$/); // a hidden "•" separator comes first
  // No part contains another part.
  const all = Object.values(parts).flat();
  for (const a of all) for (const b of all) if (a !== b) assert.ok(!a.contains(b), "nested parts");
});

test("search Shorts item: thumbnail, title, views + date", () => {
  const doc = new JSDOM(searchPageHtml()).window.document;
  const parts = findParts(findCards(doc.body)[1]);
  assert.equal(parts.thumbnail.length, 1);
  assert.equal(parts.title.length, 1);
  assert.equal(parts.channel.length, 0);
  assert.equal(text(parts.meta[0]), "540K views · 4w ago");
});

// ---------- v0.2: search watch card (film panel) ----------

function watchCardCards() {
  const doc = new JSDOM(searchPageHtml({ watchCard: true })).window.document;
  const panel = doc.querySelector("ytd-universal-watch-card-renderer");
  return findCards(doc.body).filter((c) => panel.contains(c));
}

test("watch card: header, hero and 5 listed videos are separate cards", () => {
  const cards = watchCardCards();
  assert.deepEqual(cards.map((c) => c.tagName.toLowerCase()), [
    "ytd-watch-card-rich-header-renderer",
    "ytd-watch-card-hero-video-renderer",
    ...Array(5).fill("ytd-watch-card-compact-video-renderer"),
  ]);
  const [header, hero, item] = cards.map(extractVideo);
  const film = { id: "iUmHyeNfcXo", title: "Avengers: Doomsday", channel: "", kind: "video" };
  assert.deepEqual(header, film, "the film's name is the title, not a channel");
  assert.deepEqual(hero, film, "the hero borrows the header's name");
  assert.deepEqual(item, {
    id: "iFl4YeX6jmc",
    title: "Avengers: Doomsday | Official Trailer | In Theaters December 18",
    channel: "Marvel Entertainment",
    kind: "video",
  });
});

test("watch card parts", () => {
  const [header, hero, item] = watchCardCards().map(findParts);
  assert.match(text(header.title[0]), /^Avengers: Doomsday/); // (a hidden tooltip repeats it)
  assert.equal(header.channel.length, 0, "film name is claimed by title first");
  assert.equal(text(header.meta[0]), "2026 film");
  const heroThumbs = hero.thumbnail.map((e) => e.id || e.tagName.toLowerCase());
  assert.ok(heroThumbs.includes("hero-image") && heroThumbs.includes("call-to-action-button"), heroThumbs.join());
  assert.equal(item.thumbnail.length, 1);
  assert.match(text(item.title[0]), /^Avengers: Doomsday \| Official Trailer/);
  assert.equal(text(item.channel[0]), "Marvel Entertainment");
  assert.equal(text(item.meta[0]), "24M • 4mo ago");
});

test("search result with an AI Summary box: the box is covered with the title", () => {
  const doc = new JSDOM(fixture("search-video-summary.html")).window.document;
  const [card] = findCards(doc.body);
  assert.deepEqual(extractVideo(card), {
    id: videoIdFromHref(card.querySelector("a#video-title").getAttribute("href")),
    title: "Avengers: Doomsday | Final Trailer | In Theaters December 18",
    channel: "Marvel Entertainment",
    kind: "video",
  });
  const parts = findParts(card);
  const summary = parts.title.find((e) => e.tagName.toLowerCase() === "ytd-expandable-metadata-renderer");
  assert.ok(summary, "summary box is a title part");
  assert.match(summary.textContent, /Summary/);
  assert.match(summary.textContent, /hidden history/, "includes the collapsed and expanded summary text");
  assert.ok(summary.querySelector('button[aria-label="More"]'), "expand button is inside the covered box");
  const all = Object.values(parts).flat();
  for (const a of all) for (const b of all) if (a !== b) assert.ok(!a.contains(b), "nested parts");
});

test("fallback: a lockup outside every known card (e.g. a search playlist) is a card", () => {
  const doc = new JSDOM(
    "<ytd-search><ytd-item-section-renderer><div id='contents'>" + fixture("sidebar-card.html") + "</div></ytd-item-section-renderer></ytd-search>"
  ).window.document;
  const cards = findCards(doc.body);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].tagName.toLowerCase(), "yt-lockup-view-model");
  assert.deepEqual(extractVideo(cards[0]), SIDEBAR);
  const parts = findParts(cards[0]);
  for (const name of ["thumbnail", "title", "channel", "meta"]) assert.ok(parts[name].length > 0, name);
});

test("notification (bell) item: id, channel and title from the message; parts", () => {
  const { NOTIFICATION } = require("./helpers/page.js");
  const doc = new JSDOM(fixture("notification-item.html")).window.document;
  const cards = findCards(doc.body);
  assert.equal(cards.length, 1);
  assert.deepEqual(extractVideo(cards[0]), NOTIFICATION);
  const parts = findParts(cards[0]);
  assert.ok(parts.thumbnail[0].classList.contains("thumbnail-container"));
  assert.ok(parts.title[0].classList.contains("message"));
  assert.equal(parts.channel[0].id, "avatar");
  assert.equal(text(parts.meta[0]), "22 hours ago");
  // A message without the "Channel uploaded: Title" spans is all title.
  const msg = cards[0].querySelector(".message");
  msg.innerHTML = "<span>Premiering now: Big Reveal</span>";
  assert.deepEqual(extractVideo(cards[0]), { ...NOTIFICATION, title: "Premiering now: Big Reveal", channel: "" });
});

test("player end wall: 12 tiles, each its own card, with every part", () => {
  const { WALL_TILE } = require("./helpers/page.js");
  const doc = new JSDOM(fixture("endscreen-wall.html")).window.document;
  const cards = findCards(doc.body);
  assert.equal(cards.length, 12);
  const videos = cards.map(extractVideo);
  assert.ok(videos.every((v) => v && v.id && v.title && v.channel && v.area === "player"));
  const tile = cards.find((c) => extractVideo(c).id === WALL_TILE.id);
  assert.deepEqual(extractVideo(tile), WALL_TILE);
  const parts = findParts(tile);
  assert.ok(parts.thumbnail[0].classList.contains("ytp-modern-videowall-still-image"));
  assert.equal(text(parts.title[0]), WALL_TILE.title);
  assert.equal(text(parts.channel[0]), "Vanity Fair");
  assert.equal(text(parts.meta[0]), "1.5M • 1d ago");
  // Title falls back to the aria-label.
  parts.title[0].textContent = "";
  assert.match(extractVideo(tile).title, /^'Dune: Part Three'/);
});

test("end-screen element (last seconds): id, title, no channel; parts", () => {
  const doc = new JSDOM(fixture("endscreen-cards.html")).window.document;
  const [card, ...rest] = findCards(doc.body);
  assert.equal(rest.length, 0);
  assert.deepEqual(extractVideo(card), {
    id: "IACptoEoVko",
    title: "A Resposta do Marcos Ceifeiro + Resposta da Gih Pink e Krisma",
    channel: "",
    kind: "video",
    area: "player",
  });
  const parts = findParts(card);
  assert.ok(parts.thumbnail[0].classList.contains("ytp-ce-covering-image"));
  assert.ok(parts.title[0].classList.contains("ytp-ce-video-title"));
  assert.equal(parts.channel.length, 0);
  assert.equal(text(parts.meta[0]), "6:17:14");
  // A channel end-screen element (no watch link) is not a video.
  card.querySelector("a").setAttribute("href", "https://www.youtube.com/@someone");
  assert.equal(extractVideo(card), null);
});

test("autoplay countdown: id, title, author; parts", () => {
  const doc = new JSDOM(fixture("endscreen-autonav.html")).window.document;
  const [card, ...rest] = findCards(doc.body);
  assert.equal(rest.length, 0);
  assert.deepEqual(extractVideo(card), {
    id: "yllmbotPAXA",
    title: "🔴 CRYO PVE TODAY + SILVER PALACE",
    channel: "Aztecross",
    kind: "video",
    area: "player",
  });
  const parts = findParts(card);
  assert.ok(parts.thumbnail[0].classList.contains("ytp-autonav-endscreen-upnext-thumbnail"));
  assert.equal(text(parts.title[0]), "🔴 CRYO PVE TODAY + SILVER PALACE");
  assert.deepEqual(parts.channel.map(text), ["Aztecross", "Aztecross • 1.5K watching"]);
  assert.equal(text(parts.meta[0]), "1.5K watching");
  // The "Up next in 2" header stays visible.
  const all = Object.values(parts).flat();
  assert.ok(!all.some((el) => el.contains(card.querySelector(".ytp-autonav-endscreen-upnext-header"))));
});

test("autoplay: the Cancel button is found only while the countdown runs", () => {
  const { autoplayCancelFor } = require("../extension/src/selectors.js");
  const full = new JSDOM(fixture("endscreen-autonav-full.html")).window.document;
  const [card] = findCards(full.body);
  assert.equal(extractVideo(card).id, "IFFUOrW30rc");
  assert.equal(autoplayCancelFor(card).getAttribute("aria-label"), "Cancel autoplay");
  const hidden = new JSDOM(fixture("endscreen-autonav-hidden.html")).window.document;
  assert.equal(autoplayCancelFor(findCards(hidden.body)[0]), null);
  // Other cards never have one.
  assert.equal(autoplayCancelFor(findCards(new JSDOM(fixture("endscreen-cards.html")).window.document.body)[0]), null);
});

// Search survey (2026-12-16): one fixture per search block.
function searchCards(name) {
  const doc = new JSDOM("<ytd-search><div id='contents'>" + fixture(name) + "</div></ytd-search>").window.document;
  return findCards(doc.body);
}

test("search film result: title, channel; synopsis covered with the title, details as meta", () => {
  const [card, ...rest] = searchCards("search-movie.html");
  assert.equal(rest.length, 0);
  assert.deepEqual(extractVideo(card), { id: "herRuccntNE", title: "Inception", channel: "YouTube Movies & TV", kind: "video" });
  const parts = findParts(card);
  assert.ok(parts.title.some((el) => el.id === "description-text"), "synopsis");
  assert.deepEqual(parts.meta.map(text), ["Fantasy • 2020", "Actors: Ken Watanabe, Cillian Murphy, Tom Hardy Director: Christopher Nolan"]);
  assert.ok(parts.thumbnail.length && parts.channel.length);
});

test("search shelves of grid videos (Top news, an artist's videos), incl. a Short", () => {
  for (const [name, n] of [["search-shelf-news-1.html", 6], ["search-shelf-news-2.html", 6], ["search-shelf-musician.html", 5]]) {
    const cards = searchCards(name);
    assert.equal(cards.length, n, name);
    for (const card of cards) {
      const v = extractVideo(card);
      assert.ok(v && v.id && v.title && v.channel, name);
      const parts = findParts(card);
      for (const p of ["thumbnail", "title", "channel", "meta"]) assert.ok(parts[p].length, name + " " + p);
    }
  }
  const short = searchCards("search-shelf-news-1.html").map(extractVideo).find((v) => v.kind === "short");
  assert.deepEqual(short, {
    id: "4HgPcDoXxtA",
    title: "Maureen's Theory About Taylor Swift's Pregnancy Rumors... Relating to Blake Lively and Vanity Fair",
    channel: "Megyn Kelly",
    kind: "short",
  });
});

test("search blocks already covered by existing cards: Mix, artist card, Latest from, video series", () => {
  const mix = searchCards("search-mix.html");
  assert.equal(mix.length, 1);
  assert.equal(extractVideo(mix[0]).title, "Mix • Lofi hip hop");
  const artist = searchCards("search-official-card.html");
  assert.equal(artist.length, 11);
  assert.ok(artist.every((c) => c.tagName.toLowerCase() === "yt-lockup-view-model" && extractVideo(c)));
  assert.ok(artist.every((c) => c.closest("yt-official-card-view-model")));
  for (const name of ["search-shelf-latest-from.html", "search-video-series.html"]) {
    const cards = searchCards(name);
    assert.ok(cards.length >= 1 && cards.every((c) => c.tagName.toLowerCase() === "ytd-video-renderer" && extractVideo(c)), name);
  }
});

test("sponsored search results are skipped", () => {
  const cards = searchCards("search-sponsored.html");
  assert.equal(cards.length, 1);
  assert.equal(extractVideo(cards[0]), null);
});

test("search result with one-line description snippets: every snippet line is covered with the title", () => {
  for (const name of ["search-video-series.html", "search-shelf-latest-from.html"]) {
    for (const card of searchCards(name)) {
      const lines = [...card.querySelectorAll(".metadata-snippet-container-one-line")];
      const title = findParts(card).title;
      for (const line of lines) assert.ok(title.includes(line), name + ": snippet line covered");
      const desc = card.querySelector("#description-text");
      if (desc) assert.ok(title.includes(desc), name + ": description text covered");
    }
  }
  assert.equal(searchCards("search-shelf-latest-from.html").flatMap((c) => [...c.querySelectorAll(".metadata-snippet-container-one-line")]).length, 3);
});

test("playlist with no watch link (music playlist on a Home shelf): id list:ID, title, channel; parts", () => {
  const { itemIdFromHref, playlistIdFromHref } = require("../extension/src/selectors.js");
  const doc = new JSDOM("<ytd-rich-grid-renderer>" + fixture("music-playlist.html") + "</ytd-rich-grid-renderer>").window.document;
  const [card, ...rest] = findCards(doc.body);
  assert.equal(rest.length, 0);
  assert.deepEqual(extractVideo(card), {
    id: "list:RDCLAK5uy_kkkZR6KAV5kBSqDCeaBb_pDDhA83VGFwg",
    title: "Pop Before It Breaks",
    channel: "YouTube Music",
    kind: "playlist",
  });
  const parts = findParts(card);
  assert.deepEqual(parts.thumbnail.map((e) => e.tagName.toLowerCase()), ["yt-collection-thumbnail-view-model"]);
  assert.equal(text(parts.title[0]), "Pop Before It Breaks");
  assert.deepEqual(parts.channel.map(text), ["YouTube Music"]);
  assert.ok(parts.meta.some((e) => /View full playlist/.test(text(e))));
  assert.equal(playlistIdFromHref("/watch?v=abc"), null);
  assert.equal(itemIdFromHref("/playlist?list=PL1&index=2"), "list:PL1");
  assert.equal(itemIdFromHref("/watch?v=abc&list=PL1"), "abc");
});
