// Pure matching logic. Runs as a classic content script and in Node (tests).
"use strict";
(function () {
  const TubeVeil = (globalThis.TubeVeil = globalThis.TubeVeil || {});

  const PART_NAMES = ["thumbnail", "title", "channel", "meta"];
  const REGEX_RE = /^\/(.+)\/([a-z]*)$/s;
  // g and y make RegExp.test stateful (lastIndex), so they are dropped.
  const ALLOWED_FLAGS = new Set(["i", "m", "s", "u"]);

  // NFKC (full-width -> half-width), lowercase, collapse whitespace.
  function normalize(s) {
    if (typeof s !== "string") return "";
    return s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  }

  // "/source/flags" -> RegExp (always case-insensitive in v0.1). Throws on an
  // invalid regex; returns null if the pattern is plain text.
  function parseRegex(pattern) {
    const m = REGEX_RE.exec(pattern);
    if (!m) return null;
    let flags = "i";
    for (const f of m[2]) {
      if (ALLOWED_FLAGS.has(f) && !flags.includes(f)) flags += f;
    }
    return new RegExp(m[1], flags);
  }

  // Why a pattern can't be used, as a message for the options page, or null if it's fine.
  function patternError(pattern) {
    if (typeof pattern !== "string" || !normalize(pattern)) return "Pattern is empty";
    try {
      parseRegex(pattern);
      return null;
    } catch (e) {
      return "Invalid regex: " + e.message;
    }
  }

  // Returns { test(text) -> boolean, label, filter } or null if unusable
  // (invalid regex or empty pattern).
  function compileFilter(filter) {
    if (!filter || typeof filter.pattern !== "string") return null;
    const pattern = filter.pattern;
    const label = pattern;

    let re;
    try {
      re = parseRegex(pattern);
    } catch (_) {
      return null;
    }
    if (re) return { test: (text) => re.test(normalize(text)), label, filter };

    const needle = normalize(pattern);
    if (!needle) return null;
    return { test: (text) => normalize(text).includes(needle), label, filter };
  }

  function compileFilters(filters) {
    return (Array.isArray(filters) ? filters : []).map(compileFilter);
  }

  function emptyParts() {
    return { thumbnail: false, title: false, channel: false, meta: false };
  }

  // video = { id, title, channel }
  // -> { action: "none" | "remove" | "cover", parts, labels }
  function evaluate(video, compiledFilters) {
    const removeLabels = [];
    const coverLabels = [];
    const parts = emptyParts();

    for (const cf of compiledFilters || []) {
      if (!cf || !cf.filter || cf.filter.enabled === false) continue;
      const f = cf.filter;
      const fields = Array.isArray(f.fields) ? f.fields : ["title", "channel"];
      const hit = fields.some((field) => cf.test((video && video[field]) || ""));
      if (!hit) continue;

      if (f.mode === "remove") {
        if (!removeLabels.includes(cf.label)) removeLabels.push(cf.label);
      } else {
        if (!coverLabels.includes(cf.label)) coverLabels.push(cf.label);
        const cover = f.cover || {};
        for (const p of PART_NAMES) if (cover[p]) parts[p] = true;
      }
    }

    if (removeLabels.length) return { action: "remove", parts: emptyParts(), labels: removeLabels };
    if (coverLabels.length) return { action: "cover", parts, labels: coverLabels };
    return { action: "none", parts, labels: [] };
  }

  const api = { PART_NAMES, normalize, patternError, compileFilter, compileFilters, evaluate };
  TubeVeil.matcher = api;
  if (typeof module !== "undefined") module.exports = api;
})();
