// Config defaults, schema normalisation and storage helpers.
// Runs as a classic content script / page script and in Node (tests).
"use strict";
(function () {
  const TubeVeil = (globalThis.TubeVeil = globalThis.TubeVeil || {});

  const STORAGE_KEY = "tubeveil.config";
  const CONFIG_VERSION = 1;
  const FIELDS = ["title", "channel"];
  const MODES = ["reveal", "remove"];
  const STYLE_TYPES = ["blur", "solid"];
  const PART_NAMES = ["thumbnail", "title", "channel", "meta"];
  const BLUR_MIN = 4;
  const BLUR_MAX = 30;
  const COLOR_RE = /^#[0-9a-f]{6}$/i;

  const DEFAULT_CONFIG = Object.freeze({
    version: CONFIG_VERSION,
    enabled: true,
    // Shared by all filters; each filter picks blur or solid (filter.style).
    style: Object.freeze({ blurPx: 14, color: "#1f1f1f" }),
    filters: Object.freeze([]),
  });

  const DEFAULT_COVER = Object.freeze({ thumbnail: true, title: true, channel: false, meta: false });

  function isObject(v) {
    return v !== null && typeof v === "object" && !Array.isArray(v);
  }

  function newFilterId() {
    let rand = "";
    if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === "function") {
      const bytes = globalThis.crypto.getRandomValues(new Uint8Array(8));
      for (const b of bytes) rand += (b % 36).toString(36);
    } else {
      for (let i = 0; i < 8; i++) rand += Math.floor(Math.random() * 36).toString(36);
    }
    return "f_" + rand;
  }

  // A new filter with the "Add filter" defaults.
  function makeFilter(pattern) {
    return {
      id: newFilterId(),
      pattern: String(pattern || ""),
      fields: FIELDS.slice(),
      mode: "reveal",
      cover: Object.assign({}, DEFAULT_COVER),
      style: "blur",
      enabled: true,
    };
  }

  // Returns a clean filter, or null if it is structurally unusable.
  // Invalid regexes are kept (the options page flags them; the matcher skips them).
  // `fallbackStyle` migrates configs from before per-filter styles, which had
  // one global style.type.
  function normalizeFilter(raw, seenIds, fallbackStyle) {
    if (!isObject(raw)) return null;
    if (typeof raw.pattern !== "string" || raw.pattern.trim() === "") return null;

    let id = typeof raw.id === "string" && raw.id ? raw.id : newFilterId();
    while (seenIds.has(id)) id = newFilterId();
    seenIds.add(id);

    let fields = Array.isArray(raw.fields) ? FIELDS.filter((f) => raw.fields.includes(f)) : [];
    if (fields.length === 0) fields = FIELDS.slice();

    const rawCover = isObject(raw.cover) ? raw.cover : {};
    const cover = {};
    for (const p of PART_NAMES) {
      cover[p] = typeof rawCover[p] === "boolean" ? rawCover[p] : DEFAULT_COVER[p];
    }

    return {
      id,
      pattern: raw.pattern,
      fields,
      mode: MODES.includes(raw.mode) ? raw.mode : "reveal",
      cover,
      style: STYLE_TYPES.includes(raw.style) ? raw.style : fallbackStyle,
      enabled: typeof raw.enabled === "boolean" ? raw.enabled : true,
    };
  }

  // Fills missing fields and drops bad filters. Never throws.
  function normalizeConfig(raw) {
    try {
      const src = isObject(raw) ? raw : {};
      const style = isObject(src.style) ? src.style : {};
      const d = DEFAULT_CONFIG.style;

      let blurPx = Number(style.blurPx);
      blurPx = Number.isFinite(blurPx) ? Math.min(BLUR_MAX, Math.max(BLUR_MIN, Math.round(blurPx))) : d.blurPx;

      const fallbackStyle = STYLE_TYPES.includes(style.type) ? style.type : "blur";
      const seenIds = new Set();
      const filters = [];
      if (Array.isArray(src.filters)) {
        for (const f of src.filters) {
          const nf = normalizeFilter(f, seenIds, fallbackStyle);
          if (nf) filters.push(nf);
        }
      }

      return {
        version: CONFIG_VERSION,
        enabled: typeof src.enabled === "boolean" ? src.enabled : DEFAULT_CONFIG.enabled,
        style: {
          blurPx,
          color: typeof style.color === "string" && COLOR_RE.test(style.color) ? style.color : d.color,
        },
        filters,
      };
    } catch (_) {
      return normalizeConfig(undefined);
    }
  }

  function defaultArea() {
    return globalThis.chrome && globalThis.chrome.storage && globalThis.chrome.storage.sync;
  }

  // `area` defaults to chrome.storage.sync; injectable for tests.
  async function loadConfig(area = defaultArea()) {
    try {
      const got = await area.get(STORAGE_KEY);
      return normalizeConfig(got && got[STORAGE_KEY]);
    } catch (_) {
      return normalizeConfig(undefined);
    }
  }

  // Rejects on storage errors (e.g. QUOTA_BYTES_PER_ITEM) so callers can show them.
  async function saveConfig(cfg, area = defaultArea()) {
    const clean = normalizeConfig(cfg);
    await area.set({ [STORAGE_KEY]: clean });
    return clean;
  }

  const api = {
    STORAGE_KEY,
    DEFAULT_CONFIG,
    BLUR_MIN,
    BLUR_MAX,
    newFilterId,
    makeFilter,
    normalizeConfig,
    loadConfig,
    saveConfig,
  };
  TubeVeil.config = api;
  if (typeof module !== "undefined") module.exports = api;
})();
