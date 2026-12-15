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
  // On search pages: "auto" = paused or softened when related to the query
  // (matcher.searchRelation); "always" = applied as everywhere else.
  const SEARCH_MODES = ["auto", "always"];
  const PART_NAMES = ["thumbnail", "title", "channel", "meta"];
  // Where filters apply, each with its own switch. Pages are told apart by
  // address (see selectors.surfaceFor); "shorts" covers Shorts cards anywhere.
  const SURFACES = ["home", "upnext", "search", "subs", "shorts"];
  const BLUR_MIN = 4;
  const BLUR_MAX = 30;
  const COLOR_RE = /^#[0-9a-f]{6}$/i;

  const DEFAULT_CONFIG = Object.freeze({
    version: CONFIG_VERSION,
    enabled: true,
    // Shared by all filters; each filter picks blur or solid (filter.style).
    style: Object.freeze({ blurPx: 14, color: "#1f1f1f" }),
    surfaces: Object.freeze({ home: true, upnext: true, search: true, subs: true, shorts: true }),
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
      search: "auto",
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
      search: SEARCH_MODES.includes(raw.search) ? raw.search : "auto",
      enabled: typeof raw.enabled === "boolean" ? raw.enabled : true,
    };
  }

  // ---------- Compact storage format ----------
  // chrome.storage.sync allows 8 KB per item. The in-memory config above costs
  // ~170 bytes per filter as JSON; stored compactly a filter is
  // [id, pattern, bits] (~25 bytes + pattern), so a few hundred fit.
  //   stored = { v: 2, on: 0|1, b: blurPx, c: color, s: offSurfaces, f: [[id, pattern, bits], ...] }
  // `s` is a bitmask of surfaces switched OFF (SURFACE_BITS), so a missing `s`
  // (configs saved by v0.1) means every surface is on.
  const STORED_VERSION = 2;
  const QUOTA_BYTES_PER_ITEM = 8192; // chrome.storage.sync.QUOTA_BYTES_PER_ITEM
  const BITS = {
    fieldTitle: 1,
    fieldChannel: 2,
    remove: 4,
    thumbnail: 8,
    title: 16,
    channel: 32,
    meta: 64,
    solid: 128,
    disabled: 256,
    searchAlways: 512,
  };

  const SURFACE_BITS = { home: 1, upnext: 2, search: 4, subs: 8, shorts: 16 };

  function encodeFilter(f) {
    let b = 0;
    if (f.fields.includes("title")) b |= BITS.fieldTitle;
    if (f.fields.includes("channel")) b |= BITS.fieldChannel;
    if (f.mode === "remove") b |= BITS.remove;
    for (const p of PART_NAMES) if (f.cover[p]) b |= BITS[p];
    if (f.style === "solid") b |= BITS.solid;
    if (!f.enabled) b |= BITS.disabled;
    if (f.search === "always") b |= BITS.searchAlways;
    return [f.id, f.pattern, b];
  }

  function decodeFilter(a) {
    if (!Array.isArray(a) || typeof a[1] !== "string" || !Number.isInteger(a[2])) return null;
    const [id, pattern, b] = a;
    const fields = [];
    if (b & BITS.fieldTitle) fields.push("title");
    if (b & BITS.fieldChannel) fields.push("channel");
    const cover = {};
    for (const p of PART_NAMES) cover[p] = !!(b & BITS[p]);
    return {
      id,
      pattern,
      fields,
      mode: b & BITS.remove ? "remove" : "reveal",
      cover,
      style: b & BITS.solid ? "solid" : "blur",
      search: b & BITS.searchAlways ? "always" : "auto",
      enabled: !(b & BITS.disabled),
    };
  }

  // In-memory config -> what goes into storage.
  function encodeConfig(cfg) {
    const c = normalizeConfig(cfg);
    let off = 0;
    for (const name of SURFACES) if (!c.surfaces[name]) off |= SURFACE_BITS[name];
    return { v: STORED_VERSION, on: c.enabled ? 1 : 0, b: c.style.blurPx, c: c.style.color, s: off, f: c.filters.map(encodeFilter) };
  }

  // Stored value (compact, or the older plain-object form) -> plain object.
  function decodeStored(raw) {
    if (!isObject(raw) || raw.v !== STORED_VERSION) return raw;
    return {
      enabled: raw.on !== 0,
      style: { blurPx: raw.b, color: raw.c },
      surfaces: decodeSurfaces(raw.s),
      filters: Array.isArray(raw.f) ? raw.f.map(decodeFilter) : [],
    };
  }

  function decodeSurfaces(off) {
    const bits = Number.isInteger(off) ? off : 0;
    const surfaces = {};
    for (const name of SURFACES) surfaces[name] = !(bits & SURFACE_BITS[name]);
    return surfaces;
  }

  function utf8Length(str) {
    let n = 0;
    for (const ch of str) {
      const cp = ch.codePointAt(0);
      n += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    }
    return n;
  }

  // Bytes this config takes against QUOTA_BYTES_PER_ITEM (key + JSON value).
  function storageBytes(cfg) {
    return utf8Length(STORAGE_KEY) + utf8Length(JSON.stringify(encodeConfig(cfg)));
  }

  // Fills missing fields and drops bad filters. Accepts the stored compact
  // form too. Never throws.
  function normalizeConfig(raw) {
    try {
      const decoded = decodeStored(raw);
      const src = isObject(decoded) ? decoded : {};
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

      const rawSurfaces = isObject(src.surfaces) ? src.surfaces : {};
      const surfaces = {};
      for (const name of SURFACES) surfaces[name] = typeof rawSurfaces[name] === "boolean" ? rawSurfaces[name] : true;

      return {
        version: CONFIG_VERSION,
        enabled: typeof src.enabled === "boolean" ? src.enabled : DEFAULT_CONFIG.enabled,
        style: {
          blurPx,
          color: typeof style.color === "string" && COLOR_RE.test(style.color) ? style.color : d.color,
        },
        surfaces,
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

  // Rejects on storage errors so callers can show them. A config that can't
  // fit is refused before writing, with an error whose `bytes` says how big it is.
  async function saveConfig(cfg, area = defaultArea()) {
    const clean = normalizeConfig(cfg);
    const bytes = storageBytes(clean);
    if (bytes > QUOTA_BYTES_PER_ITEM) {
      const err = new Error("QUOTA_BYTES_PER_ITEM quota exceeded: " + bytes + " of " + QUOTA_BYTES_PER_ITEM + " bytes");
      err.bytes = bytes;
      throw err;
    }
    await area.set({ [STORAGE_KEY]: encodeConfig(clean) });
    return clean;
  }

  // ---------- Import / export (options page) ----------
  // A settings file is { tubeveil: 1, exported: ISO date, config: readable config }.
  // Import also takes a bare config (readable or compact form).
  const EXPORT_FORMAT = 1;

  function exportData(cfg, now = new Date()) {
    return { tubeveil: EXPORT_FORMAT, exported: now.toISOString(), config: normalizeConfig(cfg) };
  }

  // File text -> normalised config. Throws an Error with a user-facing message.
  function parseImport(text) {
    let raw;
    try {
      raw = JSON.parse(String(text).replace(/^\uFEFF/, ""));
    } catch (_) {
      throw new Error("This file isn't valid JSON.");
    }
    const body = isObject(raw) && isObject(raw.config) ? raw.config : raw;
    const decoded = decodeStored(body);
    if (!isObject(decoded) || !Array.isArray(decoded.filters)) {
      throw new Error("This doesn't look like a TubeVeil settings file.");
    }
    return normalizeConfig(decoded);
  }

  // Same filter = same pattern (ignoring surrounding space and case) and mode.
  function filterKey(f) {
    return f.mode + "|" + f.pattern.trim().toLowerCase();
  }

  // Adds the imported filters that `mine` doesn't already have; keeps my
  // general settings. -> { config, added, skipped }
  function mergeConfigs(mine, imported) {
    const base = normalizeConfig(mine);
    const have = new Set(base.filters.map(filterKey));
    let added = 0;
    let skipped = 0;
    for (const f of normalizeConfig(imported).filters) {
      const key = filterKey(f);
      if (have.has(key)) {
        skipped++;
        continue;
      }
      have.add(key);
      base.filters.push(f);
      added++;
    }
    // normalizeConfig gives clashing ids fresh ones.
    return { config: normalizeConfig(base), added, skipped };
  }

  const api = {
    STORAGE_KEY,
    DEFAULT_CONFIG,
    SURFACES,
    BLUR_MIN,
    BLUR_MAX,
    QUOTA_BYTES_PER_ITEM,
    storageBytes,
    encodeConfig,
    newFilterId,
    makeFilter,
    normalizeConfig,
    loadConfig,
    saveConfig,
    exportData,
    parseImport,
    mergeConfigs,
  };
  TubeVeil.config = api;
  if (typeof module !== "undefined") module.exports = api;
})();
