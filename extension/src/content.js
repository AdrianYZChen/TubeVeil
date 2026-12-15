// Content script: finds recommendation cards, evaluates them against the
// filters and applies the result (remove, or cover with a reveal label).
//
// State lives in data attributes we own (YouTube may rewrite `class`):
//   card  data-tv-done   processed (clears the pending/hidden state)
//   card  data-tv-key    "id|title|channel" last evaluated, to detect recycling
//   card  data-tv-state  "removed" | "covered"
//   card  data-tv-area   "notifications" | "player": not one of the page's lists
//   card/part data-tv-positioned  player only: YouTube already positions it,
//                        so our CSS leaves its `position` alone
//   part  data-tv-cover        "thumbnail" | "title" | "channel" | "meta"
//   part  data-tv-cover-style  "blur" | "solid" (per filter; solid wins on overlap)
//   html  data-tv-pending, data-tv-no-preview, --tv-* variables
// The only element we add is the hover label, div.tv-label, inside covered cards.
"use strict";
(function () {
  const TV = globalThis.TubeVeil;
  if (!TV || !TV.selectors || !TV.matcher || !TV.config || TV.contentStarted) return;
  TV.contentStarted = true;

  const S = TV.selectors;
  const M = TV.matcher;
  const C = TV.config;
  const html = document.documentElement;

  const NONE = { action: "none", parts: {}, labels: [] };
  const PENDING_FAILSAFE_MS = 3000;
  // Too-broad check on search pages: a remove filter matching more than half
  // of at least this many results covers instead of removing.
  const BROAD_MIN_RESULTS = 4;
  const LABEL_CLASS = "tv-label";
  const SAFE_SELECTOR = S.SAFE_CONTROLS.join(", ");
  const PLAY_SELECTOR = S.PLAY_CONTROLS.join(", ");
  const SIDE_PANEL_SELECTOR = S.SEARCH_SIDE_PANELS.join(", ");

  const state = {
    cfg: null,
    compiled: [],
    surface: "other", // page the cards were last processed for (set below)
    query: "", // search terms of that page, if it is a search
    // On search pages: { paused: Set<id>, soft: Set<id> } for matcher.evaluate;
    // `soft` also collects filters found too broad (kept until the query changes).
    search: null,
    ready: false,
    fullScan: false,
    force: false,
    scheduled: false,
  };
  // The page in view, from its address. Never throws (a closed window has none).
  function currentPage() {
    try {
      return { surface: S.surfaceFor(location.href), query: S.searchQueryFor(location.href) };
    } catch (_) {
      return { surface: state.surface, query: state.query };
    }
  }

  // Rebuild the search context (new page, new query or new filters).
  function resetSearch() {
    state.search =
      state.surface === "search" && state.compiled ? M.searchContext(state.query, state.compiled) : null;
  }

  Object.assign(state, currentPage());

  const addedQueue = new Set(); // nodes added to the page: look for cards inside
  const touchedQueue = new Set(); // nodes whose content changed: check their card
  const sessionUnhidden = new Set(); // video ids unhidden until this tab reloads
  const results = new WeakMap(); // card -> { result, id } last applied

  // --- 1. Generated styles (built from selectors.js, so no YouTube selector
  // lives in content.css). Pending: hide cards until processed (no flash).
  function addStyle(id, css) {
    const el = document.createElement("style");
    el.id = id;
    el.textContent = css;
    html.appendChild(el);
  }
  // Outermost cards only: a nested card root (e.g. the lockup inside a home
  // grid item) is never processed itself, so it must not wait for data-tv-done.
  addStyle(
    "tubeveil-pending",
    S.CARD_ROOTS.map((s) => "html[data-tv-pending] " + s + ":not([data-tv-done])" + S.OUTER_CARD_SUFFIX).join(",\n") +
      " { visibility: hidden !important; }"
  );
  addStyle(
    "tubeveil-preview",
    S.HOVER_PREVIEW.map((s) => "html[data-tv-no-preview] " + s).join(",\n") + " { display: none !important; }"
  );
  html.setAttribute("data-tv-pending", "");

  // Never leave cards hidden if the config can't be loaded.
  const failsafe = setTimeout(() => html.removeAttribute("data-tv-pending"), PENDING_FAILSAFE_MS);

  // --- 2. Config ---
  function setConfig(raw) {
    state.cfg = C.normalizeConfig(raw);
    state.compiled = M.compileFilters(state.cfg.filters);
    resetSearch();
    const style = state.cfg.style;
    html.style.setProperty("--tv-blur", style.blurPx + "px");
    html.style.setProperty("--tv-blur-text", Math.max(8, Math.round(style.blurPx * 0.6)) + "px");
    html.style.setProperty("--tv-color", style.color);
    if (state.cfg.enabled) html.setAttribute("data-tv-pending", "");
    else {
      html.removeAttribute("data-tv-pending");
      html.removeAttribute("data-tv-no-preview");
    }
  }

  function rescanAll(force) {
    state.fullScan = true;
    state.force = state.force || force;
    schedule();
  }

  C.loadConfig().then((cfg) => {
    clearTimeout(failsafe);
    setConfig(cfg);
    state.ready = true;
    rescanAll(true);
  });

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "sync" || !(C.STORAGE_KEY in changes)) return;
      setConfig(changes[C.STORAGE_KEY].newValue);
      rescanAll(true);
    });
  } catch (_) {
    // Extension context gone (extension reloaded); this page keeps its last config.
  }

  // --- 3. Scan ---
  function schedule() {
    if (state.scheduled) return;
    state.scheduled = true;
    requestAnimationFrame(flush);
  }

  function collectCards() {
    const cards = new Set();
    if (state.fullScan) {
      for (const c of S.findCards(document)) cards.add(c);
    }
    for (const n of addedQueue) {
      if (!n.isConnected) continue;
      const own = S.cardFor(n);
      if (own) cards.add(own);
      for (const c of S.findCards(n)) cards.add(c);
    }
    for (const n of touchedQueue) {
      if (!n.isConnected) continue;
      const own = S.cardFor(n);
      if (own) cards.add(own);
    }
    addedQueue.clear();
    touchedQueue.clear();
    return cards;
  }

  function flush() {
    state.scheduled = false;
    if (!state.ready) return; // queues are kept; the first full scan covers them
    const enabled = state.cfg.enabled;
    const fullScan = state.fullScan;
    const force = state.force;
    if (!enabled && !fullScan) {
      // Master switch off: nothing to do until it is turned back on.
      addedQueue.clear();
      touchedQueue.clear();
      return;
    }
    const newCards = fullScan || addedQueue.size > 0;
    let cards = collectCards();
    state.fullScan = false;
    state.force = false;
    // Before applying anything, so too-broad filters never flash as removed.
    if (newCards && enabled && findBroadFilters()) {
      cards = new Set(S.findCards(document));
      for (const card of cards) processCard(card, true);
      return;
    }
    for (const card of cards) processCard(card, force);
  }

  // Cards on the page in view: YouTube keeps earlier pages (e.g. the home grid
  // while watching) in the DOM with the `hidden` attribute.
  function inView(card) {
    return !(card.parentElement && card.parentElement.closest("[hidden]"));
  }

  // Search pages: mark remove filters that would hide more than half the
  // results as "soft" (cover instead). Returns true if any were added.
  function findBroadFilters() {
    const ctx = state.search;
    if (!ctx || !surfaceOn("search")) return false;
    const candidates = state.compiled.filter(
      (cf) =>
        cf &&
        cf.filter.enabled !== false &&
        cf.filter.mode === "remove" &&
        cf.filter.search !== "always" &&
        !ctx.paused.has(cf.filter.id) &&
        !ctx.soft.has(cf.filter.id)
    );
    if (candidates.length === 0) return false;
    const videos = [];
    for (const card of S.findCards(document)) {
      if (!inView(card) || card.closest(SIDE_PANEL_SELECTOR)) continue;
      const v = S.extractVideo(card);
      if (v && !v.area && activeFor(v)) videos.push(v);
    }
    if (videos.length < BROAD_MIN_RESULTS) return false;
    let added = false;
    for (const cf of candidates) {
      let n = 0;
      for (const v of videos) if (M.matches(cf, v)) n++;
      if (n * 2 > videos.length) {
        ctx.soft.add(cf.filter.id);
        added = true;
      }
    }
    return added;
  }

  // --- 4. Apply ---
  // Is filtering switched on for this page (and for Shorts, if it is one)?
  function surfaceOn(surface) {
    return surface === "other" || state.cfg.surfaces[surface] !== false;
  }
  // Cards outside the page's lists: bell menu items are always filtered (like
  // "other" pages); player end-wall tiles follow the Up next switch. Neither
  // gets search pausing.
  function activeFor(video) {
    const area = video && video.area;
    const surface = area === "player" ? "upnext" : area ? "other" : state.surface;
    if (!surfaceOn(surface)) return false;
    return !(video && video.kind === "short" && !state.cfg.surfaces.shorts);
  }

  function processCard(card, force) {
    try {
      if (!state.cfg.enabled) {
        clearEffects(card);
        card.removeAttribute("data-tv-key");
        return;
      }
      const video = S.extractVideo(card);
      const key = video ? video.id + "|" + video.title + "|" + video.channel : "";
      const sameKey = card.hasAttribute("data-tv-done") && card.getAttribute("data-tv-key") === key;
      if (!force && sameKey) {
        // Same video, but YouTube may have redrawn parts of the card or dropped
        // our label: re-assert the cover (idempotent, no-op when intact).
        const last = results.get(card);
        if (last && last.result.action === "cover") applyCover(card, last.result, last.id);
        if (last) stopAutoplay(card, last.id);
        return;
      }
      card.setAttribute("data-tv-key", key);
      if (video && video.area && card.getAttribute("data-tv-area") !== video.area) {
        card.setAttribute("data-tv-area", video.area);
      }

      const result =
        video && activeFor(video) && !sessionUnhidden.has(video.id)
          ? M.evaluate(video, state.compiled, video.area ? null : state.search)
          : NONE;
      applyResult(card, result, video && video.id);
      if (result.action !== "none") stopAutoplay(card, video.id);
    } catch (e) {
      clearEffects(card);
      console.warn("[TubeVeil] could not process a card", e);
    } finally {
      card.setAttribute("data-tv-done", "");
    }
  }

  // Autoplay into a filtered video: press the player's own Cancel while the
  // countdown runs (once per countdown; the header loses its number then).
  let lastCancel = { id: null, at: 0 };
  function stopAutoplay(card, id) {
    const button = S.autoplayCancelFor(card);
    if (!button) return;
    const now = Date.now();
    if (lastCancel.id === id && now - lastCancel.at < 2000) return;
    lastCancel = { id, at: now };
    button.click();
  }

  function applyResult(card, result, id) {
    if (result.action === "remove") {
      clearEffects(card);
      card.setAttribute("data-tv-state", "removed");
    } else if (result.action === "cover") {
      applyCover(card, result, id);
    } else {
      clearEffects(card);
      return;
    }
    results.set(card, { result, id });
  }

  // The player lays out its own tiles: there our CSS must not override an
  // element's `position`. Checked before our attributes apply our rules.
  function notePosition(card, el) {
    if (card.getAttribute("data-tv-area") !== "player") return;
    const p = getComputedStyle(el).position;
    if (p && p !== "static") el.setAttribute("data-tv-positioned", "");
  }

  function applyCover(card, result, id) {
    if (card.getAttribute("data-tv-state") !== "covered") {
      notePosition(card, card);
      card.setAttribute("data-tv-state", "covered");
    }

    const found = S.findParts(card);
    const wanted = new Set();
    for (const name of M.PART_NAMES) {
      if (!result.parts[name]) continue;
      for (const el of found[name]) {
        wanted.add(el);
        if (!el.hasAttribute("data-tv-cover")) notePosition(card, el);
        if (el.getAttribute("data-tv-cover") !== name) el.setAttribute("data-tv-cover", name);
        const look = result.styles[name] || "blur";
        if (el.getAttribute("data-tv-cover-style") !== look) el.setAttribute("data-tv-cover-style", look);
      }
    }
    for (const el of card.querySelectorAll("[data-tv-cover]")) {
      if (!wanted.has(el)) uncover(el);
    }
    ensureLabel(card, result, id);
  }

  function labelOf(card) {
    for (const child of card.children) if (child.classList.contains(LABEL_CLASS)) return child;
    return null;
  }

  function labelText(result) {
    const quoted = (list) => list.map((l) => '"' + l + '"').join(", ");
    let text = "Matched " + quoted(result.labels);
    if (result.softened && result.softened.length) {
      text += " (covered, not removed, because of this search)";
    }
    return text + " · ";
  }

  // Only touches the DOM when something differs, so our own mutations settle.
  function ensureLabel(card, result, id) {
    const text = labelText(result);
    let label = labelOf(card);
    if (!label) {
      label = document.createElement("div");
      label.className = LABEL_CLASS;
      label.setAttribute("role", "button");
      label.setAttribute("tabindex", "0");
      const matched = document.createElement("span");
      matched.className = "tv-label-matched";
      const action = document.createElement("span");
      action.className = "tv-label-action";
      action.textContent = "Unhide?";
      label.append(matched, action);
      card.appendChild(label);
    }
    const matched = label.firstChild;
    if (matched.textContent !== text) matched.textContent = text; // textContent: patterns are user data
    if (label.getAttribute("data-tv-id") !== id) label.setAttribute("data-tv-id", id);
    const title = "TubeVeil: click to show this video until the tab is reloaded";
    if (label.title !== title) label.title = title;
  }

  function uncover(el) {
    el.removeAttribute("data-tv-cover");
    el.removeAttribute("data-tv-cover-style");
    el.removeAttribute("data-tv-positioned");
  }

  function clearEffects(card) {
    card.removeAttribute("data-tv-state");
    card.removeAttribute("data-tv-positioned");
    for (const el of card.querySelectorAll("[data-tv-cover]")) uncover(el);
    const label = labelOf(card);
    if (label) label.remove();
    results.delete(card);
  }

  // --- 5. Reveal: clicking the label unhides that video for the session. ---
  function unhide(label) {
    const card = S.cardFor(label);
    const id = label.getAttribute("data-tv-id");
    if (!card || !id) return;
    sessionUnhidden.add(id);
    html.removeAttribute("data-tv-no-preview");
    processCard(card, true);
    rescanAll(true); // other cards for the same video (watch card header + hero)
  }

  // --- 6. Which covered card does an event belong to? ---
  const PREVIEW_SELECTOR = S.HOVER_PREVIEW.join(", ");

  function isCovered(card) {
    return !!card && card.getAttribute("data-tv-state") === "covered";
  }

  // The topmost covered card under the pointer, looking through overlays.
  function coveredCardUnder(e) {
    if (typeof document.elementsFromPoint !== "function" || typeof e.clientX !== "number") return null;
    for (const el of document.elementsFromPoint(e.clientX, e.clientY)) {
      const card = S.cardFor(el);
      if (isCovered(card)) return card;
    }
    return null;
  }

  // YouTube lays its hover-preview player *over* the card, outside it in the
  // DOM. Treat an element outside any card as part of a covered card when it is
  // a preview element, or a link to the same video, sitting over that card.
  // (Popups such as the ⋮ menu don't match, so they keep working.)
  function overlaidCard(t, e) {
    const inPreview = PREVIEW_SELECTOR && t.closest(PREVIEW_SELECTOR);
    const link = inPreview ? null : t.closest(S.VIDEO_LINK);
    if (!inPreview && !link) return null;
    const card = coveredCardUnder(e);
    if (!card) return null;
    if (inPreview) return card;
    const last = results.get(card);
    return last && S.videoIdFromHref(link.getAttribute("href")) === last.id ? card : null;
  }

  // -> { card, blocked } for an event target. `blocked` = the event would
  // reach something that opens or previews the covered video.
  function classify(t, e) {
    const card = S.cardFor(t);
    if (card) {
      if (!isCovered(card)) return { card: null, blocked: false };
      const safe = t.closest(SAFE_SELECTOR);
      const usable = safe && card.contains(safe) && !t.closest("[data-tv-cover]") && !t.closest(PLAY_SELECTOR);
      return { card, blocked: !usable };
    }
    const over = overlaidCard(t, e);
    return { card: over, blocked: !!over };
  }

  // --- 7. Clicks on covered cards. Capture on window runs before YouTube's
  // handlers. The label unhides; other controls that don't open the video
  // (channel link, avatar, ⋮ menu) keep working; everything else is blocked.
  // A label stacked under something else in its card (e.g. the transparent
  // link YouTube lays over end-screen elements): still the label's click.
  // Hidden labels have pointer-events: none, so elementsFromPoint skips them.
  function labelUnder(t, e) {
    const card = S.cardFor(t);
    if (!isCovered(card) || typeof document.elementsFromPoint !== "function" || typeof e.clientX !== "number") return null;
    for (const el of document.elementsFromPoint(e.clientX, e.clientY)) {
      const label = el.closest && el.closest("." + LABEL_CLASS);
      if (label) return S.cardFor(label) === card ? label : null;
    }
    return null;
  }

  function onClick(e) {
    const t = e.target;
    if (!t || t.nodeType !== 1) return;
    const label = t.closest("." + LABEL_CLASS) || labelUnder(t, e);
    if (label) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.type === "click") unhide(label);
      return;
    }
    if (!classify(t, e).blocked) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  window.addEventListener("click", onClick, true);
  window.addEventListener("auxclick", onClick, true); // middle-click "open in new tab"
  window.addEventListener(
    "keydown",
    (e) => {
      const t = e.target;
      if ((e.key === "Enter" || e.key === " ") && t && t.nodeType === 1 && t.classList.contains(LABEL_CLASS)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        unhide(t);
      }
    },
    true
  );

  // --- 8. Hover preview. YouTube starts its inline preview from hover events,
  // so those events never reach YouTube while the pointer is on a covered card
  // (CSS :hover, which shows our label, is unaffected). As a second line of
  // defence, known preview elements are hidden while over a covered card.
  function onHover(e) {
    const t = e.target;
    if (!t || t.nodeType !== 1) return;
    const inLabel = !!t.closest("." + LABEL_CLASS);
    const { card, blocked } = inLabel ? { card: S.cardFor(t), blocked: false } : classify(t, e);

    if (e.type === "pointerover" || e.type === "mouseover") {
      const over = !!card;
      if (over !== html.hasAttribute("data-tv-no-preview")) {
        if (over) html.setAttribute("data-tv-no-preview", "");
        else html.removeAttribute("data-tv-no-preview");
      }
    }
    if (blocked) e.stopImmediatePropagation();
  }
  for (const type of ["pointerover", "pointerenter", "pointermove", "mouseover", "mouseenter", "mousemove"]) {
    window.addEventListener(type, onHover, true);
  }

  // --- Observe ---
  const isOurLabel = (n) => n.nodeType === 1 && n.classList.contains(LABEL_CLASS);

  const observer = new MutationObserver((mutations) => {
    let any = false;
    for (const m of mutations) {
      const target = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      // Skip our own changes (adding a label, updating its text) so covered
      // cards aren't processed twice. A label *removed* by YouTube is not
      // skipped: the card is re-checked and the label restored.
      if (target && target.closest("." + LABEL_CLASS)) continue;
      if (m.type === "childList") {
        if (m.removedNodes.length === 0 && m.addedNodes.length > 0 && [...m.addedNodes].every(isOurLabel)) continue;
        for (const n of m.addedNodes) if (n.nodeType === 1) addedQueue.add(n);
      }
      if (target) touchedQueue.add(target);
      any = true;
    }
    if (any) schedule();
  });
  observer.observe(html, {
    childList: true,
    subtree: true,
    characterData: true, // recycled cards may change text in place
    attributes: true,
    attributeFilter: ["href"], // ...or just their links
  });

  // YouTube is a single-page app; re-check everything after each navigation.
  // The address changes as soon as a navigation starts, but the old page's
  // cards stay on screen until the new data arrives (seconds, for a search).
  // So the page (surface + search query) only switches here, when the new
  // page is in; a new page re-evaluates every card.
  function onNavigated() {
    const page = currentPage();
    const changed = page.surface !== state.surface || page.query !== state.query;
    if (changed) {
      state.surface = page.surface;
      state.query = page.query;
      resetSearch();
    }
    rescanAll(changed);
  }
  window.addEventListener("yt-navigate-finish", onNavigated, true);

  // --- Popup: how many cards are covered / removed on the page in view. ---
  // YouTube keeps earlier pages (e.g. the home grid while watching) in the DOM
  // with the `hidden` attribute; those cards aren't counted.
  function counts() {
    const n = { covered: 0, removed: 0 };
    for (const card of document.querySelectorAll("[data-tv-state]")) {
      if (!inView(card) || card.hasAttribute("data-tv-area")) continue; // bell menu, player: not the page's lists
      const s = card.getAttribute("data-tv-state");
      if (s === "covered") n.covered++;
      else if (s === "removed") n.removed++;
    }
    return n;
  }
  // For the popup: which filters the current search pauses or softens.
  function searchSummary() {
    const ctx = state.search;
    if (!ctx) return null;
    const labels = (pick) =>
      state.compiled.filter((cf) => cf && cf.filter.enabled !== false && pick(cf.filter)).map((cf) => cf.label);
    return {
      query: state.query,
      paused: labels((f) => ctx.paused.has(f.id)),
      softened: labels((f) => f.mode === "remove" && ctx.soft.has(f.id)),
    };
  }

  try {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg && msg.type === "tubeveil:counts") {
        const surface = state.surface;
        sendResponse(
          Object.assign(counts(), {
            enabled: !!(state.cfg && state.cfg.enabled),
            surface,
            surfaceOn: !!state.cfg && surfaceOn(surface),
            search: searchSummary(),
          })
        );
      }
    });
  } catch (_) {
    // Extension context gone; the popup will say the tab needs a reload.
  }
})();
