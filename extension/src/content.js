// Content script: finds recommendation cards, evaluates them against the
// filters and applies the result. Phase 3: remove mode. Cover/reveal: Phase 4.
//
// Card state lives in data attributes we own (YouTube may rewrite `class`):
//   data-tv-done   card has been processed (clears the pending/hidden state)
//   data-tv-key    "id|title|channel" last evaluated, to detect card recycling
//   data-tv-state  "removed" (Phase 4 adds "covered")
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

  const state = {
    cfg: null,
    compiled: [],
    ready: false,
    fullScan: false,
    force: false,
    scheduled: false,
  };
  const addedQueue = new Set(); // nodes added to the page: look for cards inside
  const touchedQueue = new Set(); // nodes whose content changed: check their card
  const sessionUnhidden = new Set(); // video ids unhidden this session (Phase 4)

  // --- 1. Pending style: hide cards until processed, so there is no flash. ---
  const pendingStyle = document.createElement("style");
  pendingStyle.id = "tubeveil-pending";
  pendingStyle.textContent =
    S.CARD_ROOTS.map((s) => "html[data-tv-pending] " + s + ":not([data-tv-done])").join(",\n") +
    " { visibility: hidden !important; }";
  html.appendChild(pendingStyle);
  html.setAttribute("data-tv-pending", "");

  // Never leave cards hidden if the config can't be loaded.
  const failsafe = setTimeout(() => html.removeAttribute("data-tv-pending"), PENDING_FAILSAFE_MS);

  // --- 2. Config ---
  function setConfig(raw) {
    state.cfg = C.normalizeConfig(raw);
    state.compiled = M.compileFilters(state.cfg.filters);
    if (state.cfg.enabled) html.setAttribute("data-tv-pending", "");
    else html.removeAttribute("data-tv-pending");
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
    const cards = collectCards();
    state.fullScan = false;
    state.force = false;
    for (const card of cards) processCard(card, force);
  }

  // --- 4. Apply ---
  function processCard(card, force) {
    try {
      if (!state.cfg.enabled) {
        clearEffects(card);
        card.removeAttribute("data-tv-key");
        return;
      }
      const video = S.extractVideo(card);
      const key = video ? video.id + "|" + video.title + "|" + video.channel : "";
      if (!force && card.hasAttribute("data-tv-done") && card.getAttribute("data-tv-key") === key) return;
      card.setAttribute("data-tv-key", key);

      const result = video && !sessionUnhidden.has(video.id) ? M.evaluate(video, state.compiled) : NONE;
      applyResult(card, result);
    } catch (e) {
      clearEffects(card);
      console.warn("[TubeVeil] could not process a card", e);
    } finally {
      card.setAttribute("data-tv-done", "");
    }
  }

  function applyResult(card, result) {
    if (result.action === "remove") {
      card.setAttribute("data-tv-state", "removed");
    } else {
      // "none", and "cover" until Phase 4 implements it.
      clearEffects(card);
    }
  }

  function clearEffects(card) {
    card.removeAttribute("data-tv-state");
  }

  // --- Observe ---
  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.type === "childList") {
        for (const n of m.addedNodes) if (n.nodeType === 1) addedQueue.add(n);
      }
      const target = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      if (target) touchedQueue.add(target);
    }
    schedule();
  });
  observer.observe(html, {
    childList: true,
    subtree: true,
    characterData: true, // recycled cards may change text in place
    attributes: true,
    attributeFilter: ["href"], // ...or just their links
  });

  // YouTube is a single-page app; re-check everything after each navigation.
  window.addEventListener("yt-navigate-finish", () => rescanAll(false), true);
})();
