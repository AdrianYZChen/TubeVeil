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

  // SEARCH watch card: a film/show/artist panel in a right-hand column
  // (search-watch-card.html). It has a header (the film's name, which YouTube
  // puts in a ytd-channel-name, plus "2026 film"), a hero image with a "Play
  // trailer" button, and a list of compact videos. Nothing wraps just header +
  // hero, so header, hero and each listed video are separate cards; header and
  // hero both take the film's name as their title.
  const WATCH_CARD = "ytd-universal-watch-card-renderer";
  const WATCH_CARD_HEADER = "ytd-watch-card-rich-header-renderer";
  const WATCH_CARD_HERO = "ytd-watch-card-hero-video-renderer";
  const WATCH_CARD_ITEM = "ytd-watch-card-compact-video-renderer";

  // Notifications (bell menu) item (notification-item.html): one big link to
  // the video holding the channel avatar, a message "Channel uploaded: Title"
  // (one span each: channel, " uploaded: ", title), the time, and the video
  // thumbnail; then a ⋮ menu. Not tied to the page behind the menu.
  const NOTIFICATION = "ytd-notification-renderer";

  // Video player end wall (endscreen-wall.html), also used by the fullscreen
  // "more videos" grid: div.ytp-fullscreen-grid-stills-container holding tiles
  // that are each one <a href=".../watch?v=ID"> with a background-image div,
  // title, author and "views • date" spans. The player lays the tiles out itself.
  const PLAYER_TILE = "a.ytp-modern-videowall-still";
  const PLAYER_TILE_PART = ".ytp-modern-videowall-still-";
  // In-video end-screen element (endscreen-cards.html), shown in the last
  // seconds: a div the player positions with inline left/top, holding a
  // background-image thumbnail and a link with the title and duration. No
  // channel name. Channel/website/subscribe elements have no watch link and
  // are left alone.
  const END_SCREEN_ELEMENT = "div.ytp-ce-element";
  // Autoplay countdown, "Up next in 5" (endscreen-autonav.html).
  const AUTONAV = "div.ytp-autonav-endscreen-upnext-container";
  const PLAYER_CARDS = [PLAYER_TILE, END_SCREEN_ELEMENT, AUTONAV];
  // While counting down, the card's header reads "Up next in <span>8</span>"
  // (just "Up next" otherwise), and the Cancel button, a sibling of the card
  // in the countdown container, is shown (endscreen-autonav-full.html vs
  // endscreen-autonav-hidden.html).
  const AUTONAV_COUNTDOWN = ".ytp-autonav-endscreen-upnext-header-countdown-number";
  const AUTONAV_CONTAINER = ".ytp-autonav-endscreen-countdown-container";
  const AUTONAV_CANCEL = "button.ytp-autonav-endscreen-upnext-cancel-button";

  const CARD_ROOTS = [
    "ytd-rich-item-renderer", // home grid item (wraps a yt-lockup-view-model or a Shorts lockup)
    "ytd-video-renderer", // SEARCH result (also inside "Latest from …" shelves, video series)
    "ytd-movie-renderer", // SEARCH film result (search-movie.html)
    "ytd-grid-video-renderer", // SEARCH shelf item, e.g. "Top news" or an artist's videos (search-shelf-news-*.html)
    "grid-shelf-view-model .ytGridShelfViewModelGridShelfItem", // SEARCH Shorts shelf item (wraps a Shorts lockup)
    WATCH_CARD_HEADER, // SEARCH watch card
    WATCH_CARD_HERO,
    WATCH_CARD_ITEM,
    "ytd-watch-next-secondary-results-renderer yt-lockup-view-model", // sidebar
    "ytd-compact-video-renderer", // LEGACY sidebar
    NOTIFICATION, // bell menu
    PLAYER_TILE, // end wall / fullscreen grid in the video player
    END_SCREEN_ELEMENT, // end-screen video tiles during the last seconds
    AUTONAV, // autoplay countdown
    // Fallback: any other lockup (YouTube's newer card layout) not inside a
    // card above, so pages moving to it (search, channel pages, playlists and
    // Mixes) keep being filtered. Nested lockups belong to their outer card.
    "yt-lockup-view-model",
  ];

  // Cover targets. Every selector is applied and the matches are combined
  // (nested matches collapse to the outermost), so new and legacy can coexist.
  // An element listed under two parts belongs to the first (e.g. the watch
  // card's film name is a ytd-channel-name, but it is the title).
  const PARTS = {
    thumbnail: [
      "yt-collection-thumbnail-view-model", // playlist: the stacked thumbnail (music-playlist.html)
      "yt-thumbnail-view-model",
      "ytd-thumbnail", // SEARCH (and LEGACY)
      WATCH_CARD_HERO + " #hero-image",
      WATCH_CARD_HERO + " #call-to-action-button", // "Play trailer", over the image
      NOTIFICATION + " .thumbnail-container",
      PLAYER_TILE_PART + "image", // incl. the duration badge
      END_SCREEN_ELEMENT + " .ytp-ce-covering-image",
      AUTONAV + " .ytp-autonav-endscreen-upnext-thumbnail",
    ],
    title: [
      "yt-lockup-metadata-view-model h3",
      "ytm-shorts-lockup-view-model h3", // Shorts
      "#video-title", // SEARCH (and LEGACY)
      // SEARCH: description snippets, which can spoil like the title. One
      // block (search-video.html), or one line each for "From the video
      // description" and "Automatic captions" (search-video-series.html).
      "ytd-video-renderer .metadata-snippet-container",
      "ytd-video-renderer .metadata-snippet-container-one-line",
      "ytd-video-renderer #description-text",
      "ytd-video-renderer ytd-expandable-metadata-renderer", // SEARCH: "✦ Summary" box (AI summary), incl. its expand button
      "ytd-movie-renderer #description-text", // SEARCH film: synopsis
      WATCH_CARD_HEADER + " ytd-channel-name", // the film's name
      WATCH_CARD_ITEM + " .title-wrapper",
      NOTIFICATION + " .message", // the whole message, channel name included
      PLAYER_TILE_PART + "info-title",
      END_SCREEN_ELEMENT + " .ytp-ce-video-title",
      AUTONAV + " .ytp-autonav-endscreen-upnext-title",
    ],
    channel: [
      "yt-decorated-avatar-view-model", // avatar
      CHANNEL_NAME,
      FIRST_ROW + VERIFIED_ICON,
      "ytd-channel-name", // SEARCH (and LEGACY)
      "#channel-thumbnail", // SEARCH avatar
      WATCH_CARD_ITEM + " .byline",
      NOTIFICATION + " #avatar",
      PLAYER_TILE_PART + "info-author",
      AUTONAV + " .ytp-autonav-endscreen-upnext-author",
      AUTONAV + " .ytp-autonav-author-and-view", // "Author • views" (compact layout)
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
      "ytd-movie-renderer .movie-metadata-list", // SEARCH film: genre • year; actors, director
      WATCH_CARD_HEADER + " #watch-card-subtitle", // "2026 film"
      WATCH_CARD_ITEM + " .subtitle", // views, date
      NOTIFICATION + " .metadata", // "22 hours ago"
      PLAYER_TILE_PART + "view-count-and-date-info",
      END_SCREEN_ELEMENT + " .ytp-ce-video-duration",
      AUTONAV + " .ytp-autonav-view-and-date",
    ],
  };

  // Where extractVideo reads text from; the first selector that matches wins.
  const TEXT_SOURCES = {
    title: [".ytLockupMetadataViewModelTitle", "#video-title", WATCH_CARD_ITEM + " .title"],
    titleAttr: ["yt-lockup-metadata-view-model h3[title]", "#video-title[title]"],
    channel: [CHANNEL_NAME, "ytd-channel-name #text", WATCH_CARD_ITEM + " .byline"],
    watchCardName: [WATCH_CARD_HEADER + " ytd-channel-name #text"],
    shortsTitle: ["ytm-shorts-lockup-view-model h3"],
    shortsTitleAttr: ["ytm-shorts-lockup-view-model h3 a[title]"],
    notificationMessage: [NOTIFICATION + " .message"],
    playerTitle: [PLAYER_TILE_PART + "info-title", ".ytp-ce-video-title", ".ytp-autonav-endscreen-upnext-title"],
    playerChannel: [PLAYER_TILE_PART + "info-author", ".ytp-autonav-endscreen-upnext-author"],
  };

  const WATCH_LINK = 'a[href*="/watch?v="]';
  const SHORTS_LINK = 'a[href*="/shorts/"]';
  // Playlists that link to /playlist?list=ID only, with no watch link
  // (music-playlist.html: a YouTube Music playlist on a Home shelf).
  const PLAYLIST_LINK = 'a[href*="/playlist?list="]';
  // Any element with a watch address (the watch card hero is a <div href>).
  const ANY_WATCH_HREF = '[href*="/watch?v="]';
  // Any link that opens a video or playlist (blocked on covered cards).
  const VIDEO_LINK = WATCH_LINK + ", " + SHORTS_LINK + ", " + PLAYLIST_LINK;
  // Cards that are never videos, even if a watch link appears inside them.
  // Sponsored search results (ytd-search-pyv-renderer, search-sponsored.html)
  // wrap a lockup, which would otherwise be a card.
  const SKIP = ["ytd-ad-slot-renderer", "ytd-in-feed-ad-layout-renderer", "ytd-search-pyv-renderer"];
  // Confirmed 2026-12-16 on Home and search: the playing preview <video> sits in
  // div#inline-preview-player < ... < ytd-video-preview < ytd-video-preview-loader
  // < div#video-preview, directly under ytd-app (outside every card).
  const HOVER_PREVIEW = ["ytd-video-preview", "#inline-preview-player"];
  // Controls on a covered card that stay usable: channel link, avatar, ⋮ menu.
  // Everything else on a covered card (anything that opens the video) is blocked.
  const SAFE_CONTROLS = [
    "button",
    '[role="button"]',
    'a[href]:not([href*="/watch?v="]):not([href*="/shorts/"]):not([href*="/playlist?list="])',
  ];
  // Buttons that play the video, so never safe on a covered card.
  const PLAY_CONTROLS = ["ytd-call-to-action-button-renderer"];
  // Cards that aren't search results proper; left out of the too-broad count:
  // the film panel, and the artist card (search-official-card.html: an
  // artist header over a row of the artist's videos, which are lockups).
  const SEARCH_SIDE_PANELS = [WATCH_CARD, "yt-official-card-view-model"];

  const CARD_SELECTOR = CARD_ROOTS.join(", ");
  // Matches only outermost cards, like findCards (for generated CSS).
  const OUTER_CARD_SUFFIX = ":not(:is(" + CARD_SELECTOR + ") *)";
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

  // "list:ID" from a /playlist?list=ID link, else null.
  function playlistIdFromHref(href) {
    try {
      const url = new URL(href, "https://www.youtube.com");
      const list = url.pathname === "/playlist" ? url.searchParams.get("list") : null;
      return list ? "list:" + list : null;
    } catch (_) {
      return null;
    }
  }

  // What a link opens: a video id, "list:ID" for a playlist, or null.
  function itemIdFromHref(href) {
    return videoIdFromHref(href) || playlistIdFromHref(href);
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

  // Watch card header or hero -> { id, title: film name, channel: "", kind: "video" }.
  function extractWatchCardHead(card) {
    const link = card.querySelector(ANY_WATCH_HREF);
    const id = link && videoIdFromHref(link.getAttribute("href"));
    if (!id) return null;
    const panel = card.closest(WATCH_CARD) || card;
    const name = first(panel, TEXT_SOURCES.watchCardName);
    return { id, title: cleanText(name && name.textContent), channel: "", kind: "video" };
  }

  // Bell menu item -> { id, title, channel, kind, area: "notifications" }.
  // The message's spans are [channel, " uploaded: ", title...]; with fewer
  // spans (other notification kinds) the whole message is the title.
  function extractNotification(card) {
    const link = card.querySelector(VIDEO_LINK);
    const id = link && videoIdFromHref(link.getAttribute("href"));
    if (!id) return null;
    const message = first(card, TEXT_SOURCES.notificationMessage);
    const spans = message ? [...message.children].filter((el) => el.tagName === "SPAN") : [];
    let title;
    let channel = "";
    if (spans.length >= 3) {
      channel = cleanText(spans[0].textContent);
      title = cleanText(spans.slice(2).map((s) => s.textContent).join(""));
    } else {
      title = cleanText(message && message.textContent);
    }
    const kind = /\/shorts\//.test(link.getAttribute("href")) ? "short" : "video";
    return { id, title, channel, kind, area: "notifications" };
  }

  // Video player cards (end wall tile, which is the link itself; end-screen
  // element; autoplay countdown) -> { ..., area: "player" }.
  function extractPlayerCard(card) {
    const link = card.matches(WATCH_LINK) ? card : card.querySelector(WATCH_LINK);
    const id = link && videoIdFromHref(link.getAttribute("href"));
    if (!id) return null;
    const titleNode = first(card, TEXT_SOURCES.playerTitle);
    // aria-label adds the duration or ", video": only a fallback.
    const title = cleanText(titleNode && titleNode.textContent) || cleanText(card.getAttribute("aria-label"));
    const channelNode = first(card, TEXT_SOURCES.playerChannel);
    return { id, title, channel: cleanText(channelNode && channelNode.textContent), kind: "video", area: "player" };
  }

  // -> { id, title, channel, kind: "video" | "short" | "playlist", area? },
  // or null for anything else (ads, posts, channels). A playlist's id is
  // "list:ID". `area` is set for cards that don't
  // belong to the page's lists ("notifications": the bell menu; "player": the
  // video player's end wall).
  function extractVideo(card) {
    if (!card || !card.querySelector) return null;
    if (card.closest(SKIP_SELECTOR) || card.querySelector(SKIP_SELECTOR)) return null;
    if (card.matches(NOTIFICATION)) return extractNotification(card);
    if (card.matches(PLAYER_CARDS.join(", "))) return extractPlayerCard(card);
    if (card.matches(WATCH_CARD_HEADER + ", " + WATCH_CARD_HERO)) return extractWatchCardHead(card);

    let link = card.querySelector(WATCH_LINK);
    let id = link && videoIdFromHref(link.getAttribute("href"));
    let kind = "video";
    if (!id) {
      const short = extractShort(card);
      if (short) return short;
      // A Short in an ordinary card (e.g. a "Top news" shelf item), or a
      // playlist with no watch link: read like a video.
      link = card.querySelector(SHORTS_LINK);
      id = link && videoIdFromHref(link.getAttribute("href"));
      kind = "short";
      if (!id) {
        link = card.querySelector(PLAYLIST_LINK);
        id = link && playlistIdFromHref(link.getAttribute("href"));
        kind = "playlist";
      }
      if (!id) return null;
    }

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

    return { id, title, channel, kind };
  }

  // The autoplay Cancel button for an autoplay card that is counting down,
  // else null.
  function autoplayCancelFor(card) {
    if (!card || !card.matches(AUTONAV) || !card.querySelector(AUTONAV_COUNTDOWN)) return null;
    const container = card.closest(AUTONAV_CONTAINER);
    return (container && container.querySelector(AUTONAV_CANCEL)) || null;
  }

  // -> { thumbnail: [el…], title: [el…], channel: [el…], meta: [el…] }
  function findParts(card) {
    const parts = {};
    const claimed = new Set();
    for (const [name, selectors] of Object.entries(PARTS)) {
      const els = [];
      for (const s of selectors) {
        for (const el of card.querySelectorAll(s)) if (!els.includes(el) && !claimed.has(el)) els.push(el);
      }
      parts[name] = outermost(els);
      for (const el of els) claimed.add(el);
    }
    return parts;
  }

  const api = {
    CARD_ROOTS,
    CARD_SELECTOR,
    OUTER_CARD_SUFFIX,
    PARTS,
    TEXT_SOURCES,
    WATCH_LINK,
    VIDEO_LINK,
    SKIP,
    HOVER_PREVIEW,
    SAFE_CONTROLS,
    PLAY_CONTROLS,
    SEARCH_SIDE_PANELS,
    NOTIFICATION,
    surfaceFor,
    searchQueryFor,
    findCards,
    cardFor,
    videoIdFromHref,
    playlistIdFromHref,
    itemIdFromHref,
    extractVideo,
    findParts,
    autoplayCancelFor,
  };
  TubeVeil.selectors = api;
  if (typeof module !== "undefined") module.exports = api;
})();
