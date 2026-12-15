// Every YouTube DOM selector lives here, plus the helpers that read cards.
// Runs as a classic content script and in Node (jsdom tests).
//
// Verified against test/fixtures/ (captured 2026-12-15). The home grid and the
// watch sidebar use the `yt-lockup-view-model` layout; search results still use
// the older `ytd-video-renderer` (search-video.html), whose selectors are marked
// SEARCH. Selectors marked LEGACY have no fixture.
//
// Solid-cover note: every part below resolves to an element that can hold
// `::after` (custom elements, h3, span), never a bare <img>. The channel name and
// meta parts are inline <span>s, so content.css must give covered parts
// `position: relative` (and `display: inline-block` for inline spans).
"use strict";
(function () {
  const TubeVeil = (globalThis.TubeVeil = globalThis.TubeVeil || {});

  // Metadata rows: home puts "Channel · views · date" in one row; the sidebar
  // puts the channel in row 1 and "views · date" in row 2.
  const META_VIEW = "yt-content-metadata-view-model";
  const ROW = ".ytContentMetadataViewModelMetadataRow";
  const TEXT = ".ytContentMetadataViewModelMetadataText";
  const CHANNEL_NAME = META_VIEW + " > " + ROW + ":first-child > " + TEXT + ":first-child";
  const FIRST_ROW = META_VIEW + " > " + ROW + ":first-child > ";
  const VERIFIED_ICON = ".ytContentMetadataViewModelIcon"; // tick right after the channel name
  const LEADING_ICON = ".ytContentMetadataViewModelLeadingIcon"; // ▷ before the view count
  const DELIMITER = ".ytContentMetadataViewModelDelimiter"; // the "·" between items

  // Shorts shelf items (home): a ytd-rich-item-renderer holding a Shorts lockup
  // (the -v2 element wraps the plain one). Links go to /shorts/ID; there is
  // no channel name on these cards.
  const SHORTS_LOCKUP = "ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2";

  const CARD_ROOTS = [
    "ytd-rich-item-renderer", // home grid item (wraps a yt-lockup-view-model or a Shorts lockup)
    "ytd-video-renderer", // SEARCH result
    "grid-shelf-view-model .ytGridShelfViewModelGridShelfItem", // SEARCH Shorts shelf item (wraps a Shorts lockup)
    "ytd-watch-next-secondary-results-renderer yt-lockup-view-model", // sidebar
    "ytd-compact-video-renderer", // LEGACY sidebar
  ];

  // Cover targets. Every selector is applied and the matches are combined
  // (nested matches collapse to the outermost), so new and legacy can coexist.
  const PARTS = {
    thumbnail: [
      "yt-thumbnail-view-model",
      "ytd-thumbnail", // LEGACY
    ],
    title: [
      "yt-lockup-metadata-view-model h3",
      "ytm-shorts-lockup-view-model h3", // Shorts
      "#video-title", // SEARCH (and LEGACY)
      "ytd-video-renderer .metadata-snippet-container", // SEARCH: description snippet, can spoil like the title
    ],
    channel: [
      "yt-decorated-avatar-view-model", // avatar
      CHANNEL_NAME,
      FIRST_ROW + VERIFIED_ICON,
      "ytd-channel-name", // SEARCH (and LEGACY)
      "#channel-thumbnail", // SEARCH avatar
      "#avatar-link", // LEGACY
    ],
    meta: [
      // home: views, date, the ▷ icon and "·" separators on the channel's row
      FIRST_ROW + TEXT + ":not(:first-child)",
      FIRST_ROW + LEADING_ICON,
      FIRST_ROW + DELIMITER,
      META_VIEW + " > " + ROW + ":not(:first-child)", // sidebar: whole views/date row
      ".shortsLockupViewModelHostMetadataSubhead", // Shorts: view count
      "#metadata-line", // SEARCH (and LEGACY): views, date
    ],
  };

  // Where extractVideo reads text from; the first selector that matches wins.
  const TEXT_SOURCES = {
    title: [".ytLockupMetadataViewModelTitle", "#video-title"],
    titleAttr: ["yt-lockup-metadata-view-model h3[title]", "#video-title[title]"],
    channel: [CHANNEL_NAME, "ytd-channel-name #text"],
    shortsTitle: ["ytm-shorts-lockup-view-model h3"],
    shortsTitleAttr: ["ytm-shorts-lockup-view-model h3 a[title]"],
  };

  const WATCH_LINK = 'a[href*="/watch?v="]';
  const SHORTS_LINK = 'a[href*="/shorts/"]';
  // Any link that opens a video (blocked on covered cards).
  const VIDEO_LINK = WATCH_LINK + ", " + SHORTS_LINK;
  // Cards that are never videos, even if a watch link appears inside them.
  const SKIP = ["ytd-ad-slot-renderer", "ytd-in-feed-ad-layout-renderer"];
  const HOVER_PREVIEW = ["ytd-video-preview", "#inline-preview-player"];
  // Controls on a covered card that stay usable: channel link, avatar, ⋮ menu.
  // Everything else on a covered card (anything that opens the video) is blocked.
  const SAFE_CONTROLS = ["button", '[role="button"]', 'a[href]:not([href*="/watch?v="]):not([href*="/shorts/"])'];

  const CARD_SELECTOR = CARD_ROOTS.join(", ");
  const SKIP_SELECTOR = SKIP.join(", ");

  // Which page a URL is, by path. Surfaces with a switch in the options:
  // home, upnext (watch page sidebar), search, subs (Subscriptions feed and
  // channel pages). Any other page is "other" and is always filtered.
  const SURFACE_PATHS = [
    ["home", /^\/$/],
    ["upnext", /^\/watch$/],
    ["search", /^\/results$/],
    ["subs", /^\/(feed\/subscriptions|@[^/]+|channel\/|c\/|user\/)/],
  ];

  function surfaceFor(url) {
    let path;
    try {
      path = new URL(url, "https://www.youtube.com").pathname;
    } catch (_) {
      return "other";
    }
    for (const [name, re] of SURFACE_PATHS) if (re.test(path)) return name;
    return "other";
  }

  // The search terms on a results page ("" elsewhere).
  function searchQueryFor(url) {
    try {
      const u = new URL(url, "https://www.youtube.com");
      return u.pathname === "/results" ? u.searchParams.get("search_query") || "" : "";
    } catch (_) {
      return "";
    }
  }

  function cleanText(s) {
    return (s || "").replace(/\s+/g, " ").trim();
  }

  function first(root, selectors) {
    for (const s of selectors) {
      const el = root.querySelector(s);
      if (el) return el;
    }
    return null;
  }

  // Drop elements contained in another element of the list.
  function outermost(els) {
    return els.filter((el) => !els.some((other) => other !== el && other.contains(el)));
  }

  // All card roots in `root` (and `root` itself), skipping cards nested in cards.
  function findCards(root) {
    const found = [];
    if (root.matches && root.matches(CARD_SELECTOR)) found.push(root);
    if (root.querySelectorAll) found.push(...root.querySelectorAll(CARD_SELECTOR));
    return found.filter((card) => {
      const parent = card.parentElement;
      return !(parent && parent.closest(CARD_SELECTOR));
    });
  }

  // The card root containing `el`, if any (outermost).
  function cardFor(el) {
    let card = el && el.closest ? el.closest(CARD_SELECTOR) : null;
    while (card && card.parentElement) {
      const outer = card.parentElement.closest(CARD_SELECTOR);
      if (!outer) break;
      card = outer;
    }
    return card;
  }

  // Video id from a /watch?v=ID or /shorts/ID link.
  function videoIdFromHref(href) {
    try {
      const url = new URL(href, "https://www.youtube.com");
      const short = /^\/shorts\/([\w-]+)/.exec(url.pathname);
      if (short) return short[1];
      const v = url.pathname === "/watch" ? url.searchParams.get("v") : null;
      return v || null;
    } catch (_) {
      return null;
    }
  }

  // A Shorts shelf item -> { id, title, channel: "", kind: "short" } or null.
  function extractShort(card) {
    const lockup = card.querySelector(SHORTS_LOCKUP);
    const link = lockup && lockup.querySelector(SHORTS_LINK);
    const id = link && videoIdFromHref(link.getAttribute("href"));
    if (!id) return null;
    const titleNode = first(card, TEXT_SOURCES.shortsTitle);
    let title = cleanText(titleNode && titleNode.textContent);
    if (!title) {
      const withAttr = first(card, TEXT_SOURCES.shortsTitleAttr);
      title = cleanText(withAttr && withAttr.getAttribute("title"));
    }
    return { id, title, channel: "", kind: "short" };
  }

  // -> { id, title, channel, kind: "video" | "short" }, or null for non-videos
  // (ads, posts, playlists).
  function extractVideo(card) {
    if (!card || !card.querySelector) return null;
    if (card.matches(SKIP_SELECTOR) || card.querySelector(SKIP_SELECTOR)) return null;

    const link = card.querySelector(WATCH_LINK);
    const id = link && videoIdFromHref(link.getAttribute("href"));
    if (!id) return extractShort(card);

    const titleNode = first(card, TEXT_SOURCES.title);
    let title = cleanText(titleNode && titleNode.textContent);
    if (!title) {
      const withAttr = first(card, TEXT_SOURCES.titleAttr);
      title = cleanText((withAttr && withAttr.getAttribute("title")) || link.getAttribute("title"));
    }
    if (!title) {
      // The title link carries the aria-label; the first watch link is usually the thumbnail.
      const labelled = (titleNode && titleNode.closest("[aria-label]")) || card.querySelector(WATCH_LINK + "[aria-label]");
      title = cleanText(labelled && card.contains(labelled) ? labelled.getAttribute("aria-label") : "");
    }

    const channelNode = first(card, TEXT_SOURCES.channel);
    const channel = cleanText(channelNode && channelNode.textContent);

    return { id, title, channel, kind: "video" };
  }

  // -> { thumbnail: [el…], title: [el…], channel: [el…], meta: [el…] }
  function findParts(card) {
    const parts = {};
    for (const [name, selectors] of Object.entries(PARTS)) {
      const els = [];
      for (const s of selectors) {
        for (const el of card.querySelectorAll(s)) if (!els.includes(el)) els.push(el);
      }
      parts[name] = outermost(els);
    }
    return parts;
  }

  const api = {
    CARD_ROOTS,
    CARD_SELECTOR,
    PARTS,
    TEXT_SOURCES,
    WATCH_LINK,
    VIDEO_LINK,
    SKIP,
    HOVER_PREVIEW,
    SAFE_CONTROLS,
    surfaceFor,
    searchQueryFor,
    findCards,
    cardFor,
    videoIdFromHref,
    extractVideo,
    findParts,
  };
  TubeVeil.selectors = api;
  if (typeof module !== "undefined") module.exports = api;
})();
